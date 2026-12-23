// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArcTradeOrders, AggregatorV3Interface} from "../ArcTradeOrders.sol";

/// @dev Stands in for Arc's USDC on a local fork. The real one moves the native coin through a precompile Foundry does not have.
///      This one reads the same native balances (6 decimals on top of 18), so every pool's USDC reserve is its real one, and keeps
///      ERC-20 moves as a difference in storage, which a reverted call undoes like any other write (a `vm.deal` is not reliably undone).
contract ForkUSDC {
    uint256 private constant UNIT = 1e12;

    struct Store {
        mapping(address => mapping(address => uint256)) allowances;
        mapping(address => int256) moved;
    }

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    /// @dev A slot of its own, so it cannot collide with what the real token's proxy left in storage.
    function _store() private pure returns (Store storage s) {
        bytes32 slot = keccak256("fork.usdc.store");
        assembly { s.slot := slot }
    }

    function decimals() external pure returns (uint8) { return 6; }
    function symbol() external pure returns (string memory) { return "USDC"; }
    function allowance(address o, address s) external view returns (uint256) { return _store().allowances[o][s]; }

    function balanceOf(address a) public view returns (uint256) {
        int256 total = int256(a.balance / UNIT) + _store().moved[a];
        return total > 0 ? uint256(total) : 0;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        _store().allowances[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = _store().allowances[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "allowance");
            _store().allowances[from][msg.sender] = allowed - value;
        }
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) private {
        require(balanceOf(from) >= value, "balance");
        _store().moved[from] -= int256(value);
        _store().moved[to] += int256(value);
        emit Transfer(from, to, value);
    }
}

/// @notice The order contract against the real KyberSwap router, real Arc mainnet pools and real Chainlink feeds, on a local fork.
///         Run by scripts/fork-mainnet-test.ts, which fetches the live calldata. Skipped otherwise: it needs the network.
contract ArcTradeOrdersForkMainnetTest is Test {
    address private constant USDC = 0x3600000000000000000000000000000000000000;
    address private constant EURC = 0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1;
    address private constant KYBER = 0x6131B5fae19EA4f9D964eAc0408E4408b66337b5;
    address private constant USDC_FEED = 0x84EA90AC252Dc437031461836DB5164219147905;
    address private constant EURC_FEED = 0x361b95c10b76Ca3f35C686d423e43A951755Bf23;
    address private constant ORDERS_AT = 0x7a19e9c0C2d7fE1B3f4f1Fa04bD39B2e06A4C5d1;

    uint256 private constant BUY = 10e6; // USDC per order and per DCA buy
    uint256 private constant SELL = 8e6; // EURC per sell order
    uint16 private constant SLIP = 300;

    bool private live;
    ArcTradeOrders private arc;
    address private owner = makeAddr("fork-owner");
    address private treasury = makeAddr("fork-treasury");
    address private keeper;
    address private user;

    function setUp() public {
        live = vm.envOr("FORK_E2E", false);
        if (!live) return;
        vm.createSelectFork(vm.envString("FORK_RPC"), vm.envUint("FORK_BLOCK"));
        keeper = vm.envAddress("FORK_KEEPER");
        user = vm.envAddress("FORK_USER");

        vm.etch(USDC, address(new ForkUSDC()).code);

        // The mainnet settings, through the real timelock (shortened to the minimum hour).
        deployCodeTo("ArcTradeOrders.sol:ArcTradeOrders", abi.encode(owner, USDC, uint32(1 hours), address(0)), ORDERS_AT);
        arc = ArcTradeOrders(ORDERS_AT);
        vm.startPrank(owner);
        bytes32[5] memory ids;
        ids[0] = arc.queueTokenConfig(USDC, USDC_FEED, 172800);
        ids[1] = arc.queueTokenConfig(EURC, EURC_FEED, 172800);
        ids[2] = arc.queueSwapTarget(KYBER, true);
        ids[3] = arc.queueParam(arc.KIND_PLATFORM_FEE(), 10);
        ids[4] = arc.queueParam(arc.KIND_KEEPER_FLAT_FEE(), 10_000);
        arc.setTreasury(treasury);
        arc.setKeeperFeeBps(0);
        arc.setMinOrderQuote(1e6);
        skip(1 hours);
        for (uint256 i; i < ids.length; ++i) arc.applyConfig(ids[i]);
        vm.stopPrank();

        vm.deal(user, 1_000e18); // 1,000 USDC
        vm.startPrank(user);
        IERC20(USDC).approve(ORDERS_AT, type(uint256).max);
        IERC20(EURC).approve(ORDERS_AT, type(uint256).max);
        vm.stopPrank();
    }

    modifier forkOnly() {
        vm.skip(!live);
        _;
    }

    // ------------------------------------------------------------------ helpers

    function _price() private view returns (uint256 p) {
        (p,) = arc.currentPrice(EURC);
    }

    /// @dev The EURC feed reading a price it does not have right now, to reach a trigger the live market has not.
    function _mockPrice(uint256 price18) private {
        (uint80 round,,, uint256 updated,) = AggregatorV3Interface(EURC_FEED).latestRoundData();
        (, int256 usdc,,,) = AggregatorV3Interface(USDC_FEED).latestRoundData();
        int256 answer = int256(price18 * uint256(usdc) / 1e18);
        vm.mockCall(EURC_FEED, abi.encodeCall(AggregatorV3Interface.latestRoundData, ()), abi.encode(round, answer, updated, updated, round));
    }

    /// @dev A real market buy by the user, the same way the app sends one, so there is EURC to sell.
    function _marketBuy() private returns (uint256 got) {
        uint256 before_ = IERC20(EURC).balanceOf(user);
        vm.startPrank(user);
        IERC20(USDC).approve(KYBER, 100e6);
        (bool ok,) = KYBER.call(vm.envBytes("FORK_MARKET_BUY"));
        _gas("market buy (KyberSwap, no contract of ours)");
        vm.stopPrank();
        require(ok, "market buy failed");
        got = IERC20(EURC).balanceOf(user) - before_;
    }

    function _order(ArcTradeOrders.Side side, ArcTradeOrders.OrderType t, uint256 trigger, uint256 limit, uint16 trail)
        private returns (uint256 id)
    {
        uint256 amount = side == ArcTradeOrders.Side.BUY ? BUY : SELL;
        vm.prank(user);
        id = arc.createOrder(ArcTradeOrders.CreateParams(EURC, side, t, amount, trigger, limit, trail, SLIP, uint40(block.timestamp + 1 days)));
        _gas("create order");
    }

    function _gas(string memory what) private {
        console2.log(string.concat("gas ", what), vm.lastCallGas().gasTotalUsed);
    }

    function _execute(uint256 id, bytes memory data) private {
        vm.prank(keeper);
        arc.execute(id, KYBER, data);
    }

    /// @dev Fills a sell order with live calldata and checks every balance that must move, and the ones that must not.
    function _fillSell(uint256 id, string memory what) private {
        uint256 userBefore = IERC20(USDC).balanceOf(user);
        uint256 treasuryBefore = IERC20(USDC).balanceOf(treasury);
        uint256 keeperBefore = IERC20(USDC).balanceOf(keeper);
        _execute(id, vm.envBytes("FORK_SELL"));
        _gas(what);
        uint256 net = IERC20(USDC).balanceOf(user) - userBefore;
        uint256 fee = IERC20(USDC).balanceOf(treasury) - treasuryBefore;
        uint256 flat = IERC20(USDC).balanceOf(keeper) - keeperBefore;
        uint256 gross = net + fee + flat;
        assertEq(fee, gross * 10 / 10_000, "protocol fee");
        assertEq(flat, 10_000, "flat keeper fee");
        assertEq(net, arc.getOrder(id).amountOut, "recorded output");
        console2.log("  sold 8 EURC, user received (USDC units)", net);
        vm.expectRevert(abi.encodeWithSelector(ArcTradeOrders.OrderNotOpen.selector, id));
        _execute(id, vm.envBytes("FORK_SELL"));
        _solvent();
    }

    function _solvent() private view {
        assertEq(IERC20(USDC).balanceOf(ORDERS_AT), 0, "USDC left in the contract");
        assertEq(IERC20(EURC).balanceOf(ORDERS_AT), 0, "EURC left in the contract");
        assertEq(IERC20(USDC).allowance(ORDERS_AT, KYBER), 0, "standing USDC allowance");
        assertEq(IERC20(EURC).allowance(ORDERS_AT, KYBER), 0, "standing EURC allowance");
    }

    // ------------------------------------------------------------------ scenarios

    function test_Fork_MarketBuyAndSell() public forkOnly {
        uint256 got = _marketBuy();
        console2.log("oracle EURC price (18 decimals)", _price());
        console2.log("100 USDC bought EURC units", got);
        uint256 before_ = IERC20(USDC).balanceOf(user);
        vm.startPrank(user);
        IERC20(EURC).approve(KYBER, SELL);
        (bool ok,) = KYBER.call(vm.envBytes("FORK_MARKET_SELL"));
        _gas("market sell (KyberSwap)");
        vm.stopPrank();
        assertTrue(ok, "market sell failed");
        assertGt(IERC20(USDC).balanceOf(user), before_);
    }

    function test_Fork_LimitBuy() public forkOnly {
        uint256 id = _order(ArcTradeOrders.Side.BUY, ArcTradeOrders.OrderType.LIMIT, _price() * 102 / 100, 0, 0);
        uint256 eurcBefore = IERC20(EURC).balanceOf(user);
        _execute(id, vm.envBytes("FORK_BUY"));
        _gas("execute limit buy");
        assertEq(IERC20(USDC).balanceOf(treasury), BUY * 10 / 10_000, "protocol fee");
        assertEq(IERC20(USDC).balanceOf(keeper), 10_000, "flat keeper fee");
        assertEq(IERC20(EURC).balanceOf(user) - eurcBefore, arc.getOrder(id).amountOut);
        console2.log("  spent 10 USDC, user received EURC units", arc.getOrder(id).amountOut);
        _solvent();
    }

    function test_Fork_LimitSell() public forkOnly {
        _marketBuy();
        _fillSell(_order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.LIMIT, _price() * 98 / 100, 0, 0), "execute limit sell");
    }

    function test_Fork_StopLoss() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.STOP_LOSS, p * 99 / 100, 0, 0);
        vm.expectRevert(ArcTradeOrders.NotTriggered.selector);
        _execute(id, vm.envBytes("FORK_SELL"));
        _mockPrice(p * 985 / 1000);
        _fillSell(id, "execute stop-loss");
    }

    function test_Fork_TakeProfit() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        _mockPrice(p * 97 / 100);
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.TAKE_PROFIT, p * 98 / 100, 0, 0);
        vm.clearMockedCalls();
        _fillSell(id, "execute take-profit");
    }

    function test_Fork_OcoLimitLeg() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        _mockPrice(p * 97 / 100);
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.OCO, p * 95 / 100, p * 98 / 100, 0);
        vm.expectRevert(ArcTradeOrders.NotTriggered.selector);
        _execute(id, vm.envBytes("FORK_SELL"));
        vm.clearMockedCalls();
        _fillSell(id, "execute OCO (limit leg)");
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(ArcTradeOrders.OrderNotOpen.selector, id));
        arc.cancelOrder(id);
    }

    function test_Fork_OcoStopLeg() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.OCO, p * 99 / 100, p * 101 / 100, 0);
        _mockPrice(p * 985 / 1000);
        _fillSell(id, "execute OCO (stop leg)");
    }

    /// @dev The oracle says the limit leg is reached, the pools do not pay it: the fill must revert and keep the escrow.
    function test_Fork_ALimitLegTheMarketCannotPayIsRefused() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.LIMIT, p * 105 / 100, 0, 0);
        _mockPrice(p * 106 / 100);
        vm.expectPartialRevert(ArcTradeOrders.InsufficientOutput.selector);
        _execute(id, vm.envBytes("FORK_SELL"));
        assertEq(IERC20(EURC).balanceOf(ORDERS_AT), SELL);
    }

    function test_Fork_StopLimit() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.STOP_LIMIT, p * 99 / 100, p * 95 / 100, 0);
        _mockPrice(p * 985 / 1000);
        arc.activateStop(id);
        _gas("activate stop-limit");
        vm.clearMockedCalls();
        _fillSell(id, "execute stop-limit");
    }

    function test_Fork_TrailingStop() public forkOnly {
        _marketBuy();
        uint256 p = _price();
        uint256 id = _order(ArcTradeOrders.Side.SELL, ArcTradeOrders.OrderType.TRAILING_STOP, 0, 0, 500);
        _mockPrice(p * 105 / 100);
        arc.pokeTrailing(id);
        _gas("poke trailing stop");
        _mockPrice(p * 995 / 1000);
        _fillSell(id, "execute trailing stop");
    }

    function test_Fork_Dca() public forkOnly {
        vm.prank(user);
        uint256 id = arc.createDca(EURC, BUY, 2, 3600, 0, SLIP, 0);
        _gas("create DCA");
        vm.prank(keeper);
        arc.executeDca(id, KYBER, vm.envBytes("FORK_BUY"));
        _gas("execute DCA buy");
        vm.prank(keeper);
        vm.expectRevert(ArcTradeOrders.DcaNotDue.selector);
        arc.executeDca(id, KYBER, vm.envBytes("FORK_BUY"));
        skip(3600);
        vm.prank(keeper);
        arc.executeDca(id, KYBER, vm.envBytes("FORK_BUY"));
        assertEq(uint8(arc.getDca(id).status), uint8(ArcTradeOrders.DcaStatus.COMPLETED));
        assertEq(IERC20(EURC).balanceOf(user), arc.getDca(id).totalBought);
        assertEq(IERC20(USDC).balanceOf(treasury), 2 * BUY * 10 / 10_000);
        _solvent();
    }

    function test_Fork_DcaCancelRefundsTheRest() public forkOnly {
        vm.startPrank(user);
        uint256 id = arc.createDca(EURC, BUY, 3, 3600, 0, SLIP, 0);
        vm.stopPrank();
        vm.prank(keeper);
        arc.executeDca(id, KYBER, vm.envBytes("FORK_BUY"));
        uint256 before_ = IERC20(USDC).balanceOf(user);
        vm.prank(user);
        arc.cancelDca(id);
        _gas("cancel DCA");
        assertEq(IERC20(USDC).balanceOf(user) - before_, 2 * BUY);
        _solvent();
    }

    /// @dev A keeper whose calldata pays the output to itself gets nothing: the contract counts what it received.
    function test_Fork_CalldataThatPaysTheKeeperIsRefused() public forkOnly {
        uint256 id = _order(ArcTradeOrders.Side.BUY, ArcTradeOrders.OrderType.LIMIT, _price() * 102 / 100, 0, 0);
        vm.prank(keeper);
        vm.expectRevert();
        arc.execute(id, KYBER, vm.envBytes("FORK_EVIL"));
        assertEq(IERC20(EURC).balanceOf(keeper), 0);
        assertEq(IERC20(USDC).balanceOf(ORDERS_AT), BUY);
        vm.prank(user);
        arc.cancelOrder(id);
        _gas("cancel order");
        _solvent();
    }

    function test_Fork_PauseStopsFillsAndNeverRefunds() public forkOnly {
        uint256 id = _order(ArcTradeOrders.Side.BUY, ArcTradeOrders.OrderType.LIMIT, _price() * 102 / 100, 0, 0);
        vm.prank(owner);
        arc.pause();
        vm.expectRevert(abi.encodeWithSignature("EnforcedPause()"));
        _execute(id, vm.envBytes("FORK_BUY"));
        vm.prank(user);
        arc.cancelOrder(id);
        assertEq(IERC20(USDC).balanceOf(user), 1_000e6);
        vm.prank(owner);
        arc.unpause();
        _solvent();
    }
}
