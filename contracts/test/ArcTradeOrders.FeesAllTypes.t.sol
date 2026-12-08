// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ArcTradeOrders} from "../ArcTradeOrders.sol";
import {ArcTradeOrdersTestBase} from "./ArcTradeOrders.Base.t.sol";

/// @dev One question, asked of every order type: does the protocol fee reach the treasury, in USDC, and does the owner get the
///      rest? Limit, stop-loss, take-profit, stop-limit, trailing stop, both legs of an OCO, and a recurring buy (DCA).
///      (Limit and DCA are also covered in ArcTradeOrders.V3.t.sol; this file puts all of them side by side.)
contract ArcTradeOrdersFeesAllTypesTest is ArcTradeOrdersTestBase {
    address internal treasuryWallet = makeAddr("treasury");
    uint256 internal constant PROTOCOL_BPS = 50; // 0.50%

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        arc.setTreasury(treasuryWallet);
        vm.prank(owner);
        bytes32 q = arc.queueParam(2, PROTOCOL_BPS); // KIND_PLATFORM_FEE
        skip(DELAY);
        vm.prank(owner);
        arc.applyConfig(q);
        _touch();
        assertEq(arc.platformFeeBps(), PROTOCOL_BPS);
    }

    /// @dev Executes a triggered sell at the market price and checks every balance. Returns the protocol fee that was paid.
    function _checkSell(uint256 id) internal returns (uint256 protocolFee) {
        uint256 gross = _marketOut(id);
        protocolFee = Math.mulDiv(gross, PROTOCOL_BPS, 10_000);
        uint256 keeperFee = _fee(gross);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 treasuryBefore = usdc.balanceOf(treasuryWallet);

        _execGross(id, gross);

        assertEq(usdc.balanceOf(treasuryWallet) - treasuryBefore, protocolFee, "treasury receives the protocol fee in USDC");
        assertGt(protocolFee, 0, "the fee is not rounded away");
        assertEq(wbtc.balanceOf(treasuryWallet), 0, "no coin goes to the treasury");
        assertEq(usdc.balanceOf(alice) - aliceBefore, gross - keeperFee - protocolFee, "the owner gets the rest");
        assertEq(usdc.balanceOf(address(arc)), 0, "nothing is left in the contract");
        assertEq(wbtc.balanceOf(address(arc)), 0);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_Fee_Limit() public {
        uint256 id = _limitSellBtc(65_000);
        _setBtc(66_000);
        _checkSell(id);
    }

    function test_Fee_StopLoss() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_STOP, BTC_AMT, 55_000e18, 0, 0));
        _setBtc(54_000);
        _checkSell(id);
    }

    function test_Fee_TakeProfit() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_TP, BTC_AMT, 65_000e18, 0, 0));
        _setBtc(66_000);
        _checkSell(id);
    }

    function test_Fee_StopLimit() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_STOPLIMIT, BTC_AMT, 58_000e18, 57_000e18, 0));
        _setBtc(57_500);
        arc.activateStop(id);
        _checkSell(id);
    }

    function test_Fee_TrailingStop() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_TRAIL, BTC_AMT, 0, 0, 1000));
        _setBtc(66_000);
        arc.pokeTrailing(id);
        _setBtc(59_000); // below 66,000 minus 10%
        _checkSell(id);
    }

    function test_Fee_Oco_StopLeg() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_OCO, BTC_AMT, 55_000e18, 65_000e18, 0));
        _setBtc(54_000);
        _checkSell(id);
    }

    function test_Fee_Oco_TakeProfitLeg() public {
        uint256 id = _create(alice, _p(address(wbtc), S_SELL, T_OCO, BTC_AMT, 55_000e18, 65_000e18, 0));
        _setBtc(66_000);
        _checkSell(id);
    }

    /// @dev A buy pays the fee in USDC out of the spend, before the swap, and the coin goes whole to the owner (less the keeper fee).
    function test_Fee_Buy_LimitAndDca_AreChargedInUsdcFromTheSpend() public {
        uint256 spend = 1_000e6;
        uint256 expected = Math.mulDiv(spend, PROTOCOL_BPS, 10_000);

        uint256 id = _create(alice, _p(address(wbtc), S_BUY, T_LIMIT, spend, 70_000e18, 0, 0));
        uint256 swapIn = spend - expected;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        dex.setRate(arc.baseForQuote(address(wbtc), swapIn, price), swapIn);
        vm.prank(keeper);
        arc.execute(id, address(dex), _swapData(address(usdc), address(wbtc), swapIn));
        assertEq(usdc.balanceOf(treasuryWallet), expected, "limit buy: fee in USDC");

        uint256 dcaId;
        vm.prank(alice);
        dcaId = arc.createDca(address(wbtc), spend, 2, 1 hours, 0, 100, 0);
        dex.setRate(arc.baseForQuote(address(wbtc), swapIn, price), swapIn);
        vm.prank(keeper);
        arc.executeDca(dcaId, address(dex), _swapData(address(usdc), address(wbtc), swapIn));
        assertEq(usdc.balanceOf(treasuryWallet), expected * 2, "DCA buy: fee in USDC");
        assertEq(wbtc.balanceOf(treasuryWallet), 0, "no coin goes to the treasury");
    }

    /// @dev Cancelling or letting an order expire never costs a fee: the whole input comes back.
    function test_Fee_CancelAndExpire_RefundEverything() public {
        uint256 a = _limitSellBtc(65_000);
        uint256 before_ = wbtc.balanceOf(alice);
        vm.prank(alice);
        arc.cancelOrder(a);
        assertEq(wbtc.balanceOf(alice), before_ + BTC_AMT);

        uint256 b = _limitSellBtc(65_000);
        skip(8 days);
        arc.expireOrder(b);
        assertEq(usdc.balanceOf(treasuryWallet), 0, "no fee on a refund");
    }
}
