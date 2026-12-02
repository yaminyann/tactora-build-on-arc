// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ArcTradeOrders} from "../ArcTradeOrders.sol";
import {ArcTradeOrdersTestBase} from "./ArcTradeOrders.Base.t.sol";

/// @dev Tests for the v3 additions: parameters the owner can change without a redeploy, with hard ceilings,
///      a delay on anything that could hurt open orders, an optional keeper allowlist, and a protocol fee.
contract ArcTradeOrdersV3Test is ArcTradeOrdersTestBase {
    address internal treasuryWallet = makeAddr("treasury");
    uint8 internal constant KD = 1; // ArcTradeOrders.KIND_DELAY
    uint8 internal constant KP = 2; // KIND_PLATFORM_FEE
    uint8 internal constant KK = 3; // KIND_KEEPER_FEE

    function test_Kinds_MatchTheContract() public view {
        assertEq(arc.KIND_DELAY(), KD);
        assertEq(arc.KIND_PLATFORM_FEE(), KP);
        assertEq(arc.KIND_KEEPER_FEE(), KK);
    }

    // ------------------------------------------------------------ defaults

    function test_Defaults_KeepV2Behaviour() public view {
        ArcTradeOrders.ProtocolConfig memory c = arc.protocolConfig();
        assertEq(c.configDelay, DELAY);
        assertEq(c.keeperFeeBps, 10);
        assertEq(c.platformFeeBps, 0);
        assertEq(c.treasury, owner);
        assertEq(c.maxSlippageBps, 1000);
        assertEq(c.minDcaInterval, 3600);
        assertEq(c.maxDcaBuys, 520);
        assertFalse(c.keeperAllowlistEnabled);
        assertFalse(c.paused);
    }

    // ------------------------------------------------------------ config delay

    function test_Delay_CanBeRaisedAtOnce_NotLoweredDirectly() public {
        vm.prank(owner);
        arc.setConfigDelay(3 days);
        assertEq(arc.configDelay(), 3 days);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidDelay.selector);
        arc.setConfigDelay(1 days);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidDelay.selector);
        arc.setConfigDelay(15 days);
    }

    function test_Delay_LoweringGoesThroughTheQueue() public {
        vm.prank(owner);
        bytes32 id = arc.queueParam(KD, 6 hours);
        assertEq(arc.pendingConfigEta(id), block.timestamp + DELAY);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.ConfigNotReady.selector);
        arc.applyConfig(id);
        skip(DELAY);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.ConfigDelaySet(6 hours);
        vm.prank(owner);
        arc.applyConfig(id);
        assertEq(arc.configDelay(), 6 hours);
        // The new delay governs later changes.
        vm.prank(owner);
        bytes32 next = arc.queueSwapTarget(makeAddr("x"), false);
        assertEq(arc.pendingConfigEta(next), block.timestamp + 6 hours);
    }

    function test_Delay_QueueRejectsBadValues() public {
        uint8 k = KD;
        vm.startPrank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidDelay.selector);
        arc.queueParam(k, DELAY); // not lower
        vm.expectRevert(ArcTradeOrders.InvalidDelay.selector);
        arc.queueParam(k, 30 minutes); // below the floor
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.queueParam(9, 1); // unknown kind
        vm.stopPrank();
    }

    function test_Queue_OnlyOwner_AndExpires() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.queueParam(KD, 6 hours);
        vm.prank(owner);
        bytes32 id = arc.queueParam(KD, 6 hours);
        skip(DELAY + 14 days + 1);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.ConfigExpired.selector);
        arc.applyConfig(id);
    }

    // ------------------------------------------------------------ protocol fee and treasury

    function _raisePlatformFee(uint256 bps) internal {
        vm.prank(owner);
        bytes32 id = arc.queueParam(KP, bps);
        skip(DELAY);
        vm.prank(owner);
        arc.applyConfig(id);
        _touch();
    }

    function test_PlatformFee_RaiseNeedsTheDelay_CappedAt300() public {
        uint8 k = KP;
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.FeeTooHigh.selector);
        arc.queueParam(k, 301);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.queueParam(k, 0); // not a raise
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setPlatformFeeBps(5); // raising is not allowed through the instant setter
        _raisePlatformFee(300);
        assertEq(arc.platformFeeBps(), 300);
    }

    function test_PlatformFee_LowerAtOnce() public {
        _raisePlatformFee(100);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.PlatformFeeSet(40);
        vm.prank(owner);
        arc.setPlatformFeeBps(40);
        assertEq(arc.platformFeeBps(), 40);
        vm.prank(owner);
        arc.setPlatformFeeBps(0);
        assertEq(arc.platformFeeBps(), 0);
    }

    function test_Treasury_OnlyOwner_NotZero() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.setTreasury(treasuryWallet);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.ZeroAddress.selector);
        arc.setTreasury(address(0));
        vm.expectEmit(true, false, false, false, address(arc));
        emit ArcTradeOrders.TreasurySet(treasuryWallet);
        vm.prank(owner);
        arc.setTreasury(treasuryWallet);
        assertEq(arc.treasury(), treasuryWallet);
    }

    function test_PlatformFee_PaidToTreasuryOnExecution_UserGetsTheRest() public {
        vm.prank(owner);
        arc.setTreasury(treasuryWallet);
        _raisePlatformFee(50); // 0.50%
        uint256 id = _create(alice, ArcTradeOrders.CreateParams(address(wbtc), S_SELL, T_LIMIT, BTC_AMT, 65_000e18, 0, 0, 200, _exp()));
        _setBtc(66_000);
        uint256 gross = _marketOut(id);
        uint256 keeperFee = Math.mulDiv(gross, 10, 10_000);
        uint256 protocolFee = Math.mulDiv(gross, 50, 10_000);
        uint256 aliceBefore = usdc.balanceOf(alice);
        bytes memory data = _prep(id, gross);
        vm.expectEmit(true, true, false, true, address(arc));
        emit ArcTradeOrders.PlatformFeePaid(address(usdc), treasuryWallet, protocolFee);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), protocolFee);
        assertEq(usdc.balanceOf(keeper), keeperFee);
        assertEq(usdc.balanceOf(alice), aliceBefore + gross - keeperFee - protocolFee);
        assertEq(usdc.balanceOf(address(arc)), 0);
        assertEq(arc.getOrder(id).amountOut, gross - keeperFee - protocolFee);
    }

    function test_PlatformFee_CountsAgainstTheUsersMinimum() public {
        _raisePlatformFee(300); // 3%, far above the 1% slippage the helper orders use
        uint256 id = _limitSellBtc(65_000);
        _setBtc(66_000);
        bytes memory data = _prep(id, _marketOut(id));
        vm.prank(keeper);
        vm.expectRevert();
        arc.execute(id, address(dex), data); // net is below the minimum: the order stays open
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.OPEN));
        // Setting the fee back to zero lets it fill: the user was never charged more than they accepted.
        vm.prank(owner);
        arc.setPlatformFeeBps(0);
        _execMarket(id);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    // ------------------------------------------------------------ keeper fee

    function test_KeeperFee_RaiseNeedsTheDelay_CappedAt100() public {
        uint8 k = KK;
        vm.prank(owner);
        arc.setKeeperFeeBps(0);
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setKeeperFeeBps(5); // instant raise still refused
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.FeeTooHigh.selector);
        arc.queueParam(k, 101);
        vm.prank(owner);
        bytes32 id = arc.queueParam(k, 25);
        skip(DELAY);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.KeeperFeeSet(25);
        vm.prank(owner);
        arc.applyConfig(id);
        assertEq(arc.keeperFeeBps(), 25);
    }

    // ------------------------------------------------------------ limits

    function test_Limits_OnlyOwner_AndBounded() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.setLimits(500, 600, 100);
        vm.startPrank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setLimits(5001, 600, 100);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setLimits(5, 600, 100);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setLimits(500, 299, 100);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setLimits(500, 600, 0);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setLimits(500, 600, 1001);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.LimitsSet(500, 600, 100);
        arc.setLimits(500, 600, 100);
        vm.stopPrank();
        assertEq(arc.maxSlippageBps(), 500);
    }

    function test_Limits_SlippageCeilingAppliesToNewOrders() public {
        vm.prank(owner);
        arc.setLimits(300, 3600, 520);
        ArcTradeOrders.CreateParams memory p = ArcTradeOrders.CreateParams(address(wbtc), S_SELL, T_LIMIT, BTC_AMT, 65_000e18, 0, 0, 301, _exp());
        vm.prank(alice);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.createOrder(p);
        p.maxSlippageBps = 300;
        vm.prank(alice);
        arc.createOrder(p);
        // Raising the ceiling later allows it, up to the hard ceiling.
        vm.prank(owner);
        arc.setLimits(5000, 3600, 520);
        p.maxSlippageBps = 4000;
        vm.prank(alice);
        arc.createOrder(p);
    }

    function test_Limits_DcaBoundsAreStateNotConstants() public {
        vm.prank(owner);
        arc.setLimits(1000, 7200, 10);
        vm.prank(alice);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.createDca(address(wbtc), 10e6, 4, 3600, 0, SLIP, 0); // interval below the new minimum
        vm.prank(alice);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.createDca(address(wbtc), 10e6, 11, 7200, 0, SLIP, 0); // too many buys
        vm.prank(alice);
        arc.createDca(address(wbtc), 10e6, 10, 7200, 0, SLIP, 0);
    }

    // ------------------------------------------------------------ keeper allowlist

    function test_Allowlist_OffByDefault_AnyoneCanExecute() public {
        uint256 id = _limitSellBtc(65_000);
        _setBtc(66_000);
        _execMarket(id);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_Allowlist_WhenOn_OnlyListedKeepersExecute_AllPaths() public {
        uint256 id = _limitSellBtc(65_000);
        uint256 id2 = _limitSellBtc(65_000);
        vm.prank(alice);
        arc.createDca(address(wbtc), 10e6, 3, 3600, 0, SLIP, 0);
        _setBtc(66_000);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.KeeperAllowlistSet(true);
        vm.prank(owner);
        arc.setKeeperAllowlistEnabled(true);

        bytes memory data = _prep(id, _marketOut(id));
        vm.prank(keeper);
        vm.expectRevert(ArcTradeOrders.KeeperNotAuthorized.selector);
        arc.execute(id, address(dex), data);

        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        address[] memory targets = new address[](1);
        targets[0] = address(dex);
        bytes[] memory datas = new bytes[](1);
        datas[0] = data;
        vm.prank(keeper);
        vm.expectRevert(ArcTradeOrders.KeeperNotAuthorized.selector);
        arc.executeMany(ids, targets, datas);

        vm.prank(keeper);
        vm.expectRevert(ArcTradeOrders.KeeperNotAuthorized.selector);
        arc.executeDca(1, address(dex), "");

        vm.expectEmit(true, false, false, true, address(arc));
        emit ArcTradeOrders.KeeperSet(keeper, true);
        vm.prank(owner);
        arc.setKeeper(keeper, true);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));

        // Removing the keeper stops it again, and turning the list off opens execution to everyone.
        vm.prank(owner);
        arc.setKeeper(keeper, false);
        bytes memory data2 = _prep(id2, _marketOut(id2));
        vm.prank(keeper);
        vm.expectRevert(ArcTradeOrders.KeeperNotAuthorized.selector);
        arc.execute(id2, address(dex), data2);
        vm.prank(owner);
        arc.setKeeperAllowlistEnabled(false);
        vm.prank(keeper);
        arc.execute(id2, address(dex), data2);
    }

    function test_Allowlist_NeverBlocksUsers() public {
        uint256 id = _limitSellBtc(65_000);
        vm.prank(alice);
        uint256 dca = arc.createDca(address(wbtc), 10e6, 3, 3600, 0, SLIP, 0);
        vm.prank(owner);
        arc.setKeeperAllowlistEnabled(true);
        vm.prank(owner);
        arc.pause();
        vm.startPrank(alice);
        arc.cancelOrder(id);
        arc.cancelDca(dca);
        vm.stopPrank();
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.CANCELLED));
    }

    function test_Keeper_OnlyOwnerCanManage() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.setKeeper(keeper, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.setKeeperAllowlistEnabled(true);
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.ZeroAddress.selector);
        arc.setKeeper(address(0), true);
    }

    // ------------------------------------------------------------ swap targets (the DEX and aggregator allowlist)

    function test_SwapTargets_AddWaitsForTheDelay_RemoveIsInstant() public {
        address router = address(new MockRouter());
        vm.prank(owner);
        bytes32 id = arc.queueSwapTarget(router, true);
        assertFalse(arc.swapTargets(router));
        skip(DELAY);
        vm.prank(owner);
        arc.applyConfig(id);
        assertTrue(arc.swapTargets(router));
        vm.expectEmit(true, false, false, true, address(arc));
        emit ArcTradeOrders.SwapTargetSet(router, false);
        vm.prank(owner);
        arc.disableSwapTarget(router);
        assertFalse(arc.swapTargets(router));
    }

    // ------------------------------------------------------------ pause keeps escrow reachable

    function test_Pause_BlocksNewOrdersAndExecution_NotCancels() public {
        uint256 id = _limitSellBtc(65_000);
        vm.prank(owner);
        arc.pause();
        ArcTradeOrders.CreateParams memory p = _p(address(wbtc), S_SELL, T_LIMIT, BTC_AMT, 65_000e18, 0, 0);
        vm.prank(alice);
        vm.expectRevert();
        arc.createOrder(p);
        uint256 before_ = wbtc.balanceOf(alice);
        vm.prank(alice);
        arc.cancelOrder(id);
        assertEq(wbtc.balanceOf(alice), before_ + BTC_AMT);
    }

    // ------------------------------------------------------------ the protocol fee is always paid in USDC

    /// @dev Points the treasury at a known wallet, then raises the protocol fee through the delay.
    function _feeOn(uint256 bps) internal {
        vm.prank(owner);
        arc.setTreasury(treasuryWallet);
        _raisePlatformFee(bps);
    }

    /// @dev Buy limit of `spend` USDC for BTC at a trigger above the current price, so it is executable.
    function _limitBuyBtc(uint256 spend) internal returns (uint256) {
        return _create(alice, _p(address(wbtc), S_BUY, T_LIMIT, spend, 70_000e18, 0, 0));
    }

    function test_PlatformFee_OnABuy_IsTakenInUsdcFromTheSpend_NeverInTheCoin() public {
        _feeOn(50); // 0.50%
        uint256 spend = 1_000e6;
        uint256 id = _limitBuyBtc(spend);
        uint256 usdcFee = Math.mulDiv(spend, 50, 10_000);
        uint256 swapIn = spend - usdcFee;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        uint256 keeperFee = Math.mulDiv(gross, 10, 10_000);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        uint256 aliceBtc = wbtc.balanceOf(alice);
        vm.expectEmit(true, true, false, true, address(arc));
        emit ArcTradeOrders.PlatformFeePaid(address(usdc), treasuryWallet, usdcFee);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), usdcFee, "treasury is paid in USDC");
        assertEq(wbtc.balanceOf(treasuryWallet), 0, "no coin goes to the treasury");
        assertEq(wbtc.balanceOf(keeper), keeperFee, "keeper fee stays in the coin");
        assertEq(wbtc.balanceOf(alice), aliceBtc + gross - keeperFee);
        assertEq(usdc.balanceOf(address(arc)), 0);
        assertEq(wbtc.balanceOf(address(arc)), 0);
        assertEq(usdc.allowance(address(arc), address(dex)), 0);
        assertEq(arc.getOrder(id).amountOut, gross - keeperFee);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_PlatformFee_OnABuy_KeepsTheLimitPrice_ForTheSwappedPart() public {
        _feeOn(100); // 1%
        uint256 spend = 1_000e6;
        // Limit buy at 60,100 with the oracle at 60,000: the limit is the binding floor, applied to the part that is swapped.
        uint256 id = _create(alice, _p(address(wbtc), S_BUY, T_LIMIT, spend, 60_100e18, 0, 0));
        uint256 swapIn = spend - Math.mulDiv(spend, 100, 10_000);
        uint256 atLimit = arc.baseForQuote(address(wbtc), swapIn, 60_100e18);
        // A router that pays slightly less than the limit price on the swapped part is refused ...
        dex.setRate(atLimit - 10, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        vm.prank(keeper);
        vm.expectRevert();
        arc.execute(id, address(dex), data);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.OPEN));
        // ... and one that pays the limit price (plus the keeper fee it will lose) fills.
        uint256 gross = Math.mulDiv(atLimit, 10_000, 10_000 - 10) + 2;
        dex.setRate(gross, swapIn);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_PlatformFee_OnADcaBuy_IsTakenInUsdc_AndTheWholeSpendIsCounted() public {
        _feeOn(50);
        uint256 perBuy = 100e6;
        vm.prank(alice);
        uint256 id = arc.createDca(address(wbtc), perBuy, 4, 1 days, 0, SLIP, 0);
        uint256 usdcFee = Math.mulDiv(perBuy, 50, 10_000);
        uint256 swapIn = perBuy - usdcFee;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        vm.prank(keeper);
        arc.executeDca(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), usdcFee);
        assertEq(wbtc.balanceOf(treasuryWallet), 0);
        ArcTradeOrders.Dca memory d = arc.getDca(id);
        assertEq(d.totalSpent, perBuy, "the whole spend, fee included, leaves the budget");
        assertEq(d.budgetRemaining, 3 * perBuy);
        assertEq(usdc.balanceOf(address(arc)), 3 * perBuy);
    }

    function test_PlatformFee_OnASell_IsStillTakenFromTheUsdcOutput_AndNeverFromTheCoin() public {
        _feeOn(50);
        uint256 id = _limitSellBtc(65_000);
        _setBtc(66_000);
        uint256 gross = _marketOut(id);
        bytes memory data = _prep(id, gross);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), Math.mulDiv(gross, 50, 10_000));
        assertEq(wbtc.balanceOf(treasuryWallet), 0);
    }

    function test_PlatformFee_Zero_BuyBehavesAsBefore() public {
        uint256 id = _limitBuyBtc(1_000e6);
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), 1_000e6, price);
        dex.setRate(gross, 1_000e6);
        bytes memory data = _swapData(address(usdc), address(wbtc), 1_000e6);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), 0);
        assertEq(usdc.balanceOf(address(arc)), 0);
    }

    // ------------------------------------------------------------ the flat keeper fee (always USDC)

    uint8 internal constant KF = 4; // ArcTradeOrders.KIND_KEEPER_FLAT_FEE

    /// @dev Raises the flat keeper fee through the delay and turns the percentage keeper fee off, so only the flat fee is in play.
    function _flatOn(uint256 fee) internal {
        vm.startPrank(owner);
        arc.setKeeperFeeBps(0);
        bytes32 id = arc.queueParam(KF, fee);
        vm.stopPrank();
        skip(DELAY);
        vm.prank(owner);
        arc.applyConfig(id);
        _touch();
    }

    function test_FlatKeeperFee_Kind_MatchesTheContract() public view {
        assertEq(arc.KIND_KEEPER_FLAT_FEE(), KF);
        assertEq(arc.keeperFlatFee(), 0);
        assertEq(arc.protocolConfig().keeperFlatFee, 0);
    }

    function test_FlatKeeperFee_RaiseNeedsTheDelay_LowerAtOnce_CappedAtOneUsdc() public {
        vm.startPrank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setKeeperFlatFee(5); // raising is not allowed through the instant setter
        vm.expectRevert(ArcTradeOrders.FeeTooHigh.selector);
        arc.queueParam(KF, 1_000_001);
        vm.stopPrank();
        _flatOn(1_000_000);
        assertEq(arc.keeperFlatFee(), 1_000_000);
        vm.expectEmit(false, false, false, true, address(arc));
        emit ArcTradeOrders.KeeperFlatFeeSet(10_000);
        vm.prank(owner);
        arc.setKeeperFlatFee(10_000);
        assertEq(arc.keeperFlatFee(), 10_000);
        vm.prank(owner);
        arc.setKeeperFlatFee(0);
        assertEq(arc.protocolConfig().keeperFlatFee, 0);
    }

    function test_FlatKeeperFee_OnASell_IsTakenFromTheUsdcOutput_AndPaidToTheKeeperInUsdc() public {
        _flatOn(10_000); // 0.01 USDC
        uint256 id = _limitSellBtc(65_000);
        _setBtc(66_000);
        uint256 gross = _marketOut(id);
        uint256 aliceBefore = usdc.balanceOf(alice);
        bytes memory data = _prep(id, gross);
        vm.expectEmit(true, false, false, true, address(arc));
        emit ArcTradeOrders.KeeperFlatFeePaid(keeper, 10_000);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(keeper), 10_000, "keeper is paid the flat fee in USDC");
        assertEq(usdc.balanceOf(alice), aliceBefore + gross - 10_000);
        assertEq(arc.getOrder(id).amountOut, gross - 10_000);
        assertEq(usdc.balanceOf(address(arc)), 0);
    }

    function test_FlatKeeperFee_OnABuy_IsTakenFromTheUsdcSpend_NotFromTheCoin() public {
        _flatOn(10_000);
        uint256 spend = 1_000e6;
        uint256 id = _limitBuyBtc(spend);
        uint256 swapIn = spend - 10_000;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        uint256 aliceBtc = wbtc.balanceOf(alice);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(keeper), 10_000, "keeper is paid in USDC");
        assertEq(wbtc.balanceOf(keeper), 0, "no coin goes to the keeper");
        assertEq(wbtc.balanceOf(alice), aliceBtc + gross, "the user keeps all the coin the router paid");
        assertEq(usdc.balanceOf(address(arc)), 0);
        assertEq(usdc.allowance(address(arc), address(dex)), 0);
    }

    function test_FlatKeeperFee_IsCappedAtATenthOfTheSwap_SoADustOrderIsNotEaten() public {
        _flatOn(1_000_000); // 1 USDC, far above a 0.05 USDC order
        uint256 spend = 50_000; // 0.05 USDC
        uint256 id = _limitBuyBtc(spend);
        uint256 swapIn = spend - 5_000; // capped at 10%
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(keeper), 5_000);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_FlatKeeperFee_WithTheProtocolFee_BothComeOutOfTheUsdcSpendOfABuy() public {
        vm.prank(owner);
        arc.setTreasury(treasuryWallet);
        _raisePlatformFee(10); // 0.10%
        _flatOn(10_000);
        uint256 spend = 1_000e6;
        uint256 id = _limitBuyBtc(spend);
        uint256 protocol = Math.mulDiv(spend, 10, 10_000);
        uint256 swapIn = spend - protocol - 10_000;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        vm.prank(keeper);
        arc.execute(id, address(dex), data);
        assertEq(usdc.balanceOf(treasuryWallet), protocol);
        assertEq(usdc.balanceOf(keeper), 10_000);
        assertEq(usdc.balanceOf(address(arc)), 0);
        assertEq(wbtc.balanceOf(address(arc)), 0);
    }

    function test_FlatKeeperFee_OnADcaBuy_IsTakenFromTheUsdcSpend() public {
        _flatOn(10_000);
        uint256 perBuy = 100e6;
        vm.prank(alice);
        uint256 id = arc.createDca(address(wbtc), perBuy, 4, 1 days, 0, SLIP, 0);
        uint256 swapIn = perBuy - 10_000;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        uint256 gross = arc.baseForQuote(address(wbtc), swapIn, price);
        dex.setRate(gross, swapIn);
        bytes memory data = _swapData(address(usdc), address(wbtc), swapIn);
        vm.prank(keeper);
        arc.executeDca(id, address(dex), data);
        assertEq(usdc.balanceOf(keeper), 10_000);
        assertEq(wbtc.balanceOf(keeper), 0);
        assertEq(arc.getDca(id).totalSpent, perBuy);
        assertEq(usdc.balanceOf(address(arc)), 3 * perBuy);
    }

    // ------------------------------------------------------------ fuzz: fees can never exceed their ceilings

    function testFuzz_FeesNeverExceedCeilings(uint256 platformBps, uint256 keeperBps) public {
        platformBps = bound(platformBps, 0, 1_000_000);
        keeperBps = bound(keeperBps, 0, 1_000_000);
        uint256 currentPlatform = arc.platformFeeBps();
        uint256 currentKeeper = arc.keeperFeeBps();
        vm.startPrank(owner);
        if (platformBps > 300) {
            vm.expectRevert(ArcTradeOrders.FeeTooHigh.selector);
        } else if (platformBps <= currentPlatform) {
            vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        }
        arc.queueParam(KP, platformBps);
        if (keeperBps > 100) {
            vm.expectRevert(ArcTradeOrders.FeeTooHigh.selector);
        } else if (keeperBps <= currentKeeper) {
            vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        }
        arc.queueParam(KK, keeperBps);
        vm.stopPrank();
        assertLe(arc.platformFeeBps(), 300);
        assertLe(arc.keeperFeeBps(), 100);
    }
}

/// @dev A contract with code, so it can be allowlisted as a swap target.
contract MockRouter {
    function noop() external pure {}
}
