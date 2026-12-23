// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArcTradeOrders} from "../ArcTradeOrders.sol";
import {ArcForwarder} from "../ArcForwarder.sol";
import {ArcTradeOrdersTestBase} from "./ArcTradeOrders.Base.t.sol";

/// @dev An honest swap that writes down what the orders contract says about itself while the swap is running.
contract ObservingSwapTarget {
    ArcTradeOrders public arc;
    uint256 public id;
    bool public isDca;
    uint256 public out;

    ArcTradeOrders.Status public seenStatus;
    uint256 public seenBudget;
    uint256 public seenSpent;
    uint40 public seenNext;

    constructor(ArcTradeOrders arc_) {
        arc = arc_;
    }

    function watch(uint256 id_, bool dca, uint256 out_) external {
        (id, isDca, out) = (id_, dca, out_);
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn) external returns (uint256) {
        if (isDca) {
            ArcTradeOrders.Dca memory d = arc.getDca(id);
            (seenBudget, seenSpent, seenNext) = (d.budgetRemaining, d.totalSpent, d.nextExecution);
        } else {
            seenStatus = arc.getOrder(id).status;
        }
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenOut).transfer(msg.sender, out);
        return out;
    }
}

/// @dev Checks added by the pre-mainnet hardening pass.
contract ArcTradeOrdersHardeningTest is ArcTradeOrdersTestBase {
    ObservingSwapTarget internal watcher;

    function setUp() public override {
        super.setUp();
        watcher = new ObservingSwapTarget(arc);
        _allow(address(watcher));
        wbtc.mint(address(watcher), 1e12);
        usdc.mint(address(watcher), 1e15);
    }

    function test_the_order_is_already_closed_while_the_swap_runs() public {
        uint256 id = _limitSellBtc(59_000); // under the market, so the keeper fee does not break the limit
        uint256 out = _marketOut(id);
        watcher.watch(id, false, out);
        vm.prank(keeper);
        arc.execute(id, address(watcher), _swapData(address(wbtc), address(usdc), BTC_AMT));
        assertEq(uint8(watcher.seenStatus()), uint8(ArcTradeOrders.Status.EXECUTED), "seen from inside the swap");
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.EXECUTED));
    }

    function test_the_dca_budget_and_schedule_have_already_moved_while_the_swap_runs() public {
        vm.prank(alice);
        uint256 id = arc.createDca(address(wbtc), 600e6, 3, 3600, 0, SLIP, 0);
        uint256 nextBefore = arc.getDca(id).nextExecution;
        (uint256 price,) = arc.currentPrice(address(wbtc));
        watcher.watch(id, true, arc.baseForQuote(address(wbtc), 600e6, price));
        vm.prank(keeper);
        arc.executeDca(id, address(watcher), _swapData(address(usdc), address(wbtc), 600e6));
        assertEq(watcher.seenBudget(), 1_200e6);
        assertEq(watcher.seenSpent(), 600e6);
        assertEq(watcher.seenNext(), nextBefore + 3600);
        assertGt(arc.getDca(id).totalBought, 0);
    }

    function test_a_failed_swap_still_leaves_the_order_open_and_the_plan_untouched() public {
        uint256 id = _limitSellBtc(60_000);
        watcher.watch(id, false, 1); // far too little output
        vm.prank(keeper);
        vm.expectRevert();
        arc.execute(id, address(watcher), _swapData(address(wbtc), address(usdc), BTC_AMT));
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.OPEN));
        assertEq(arc.getOrder(id).executedAt, 0);

        vm.prank(alice);
        uint256 plan = arc.createDca(address(wbtc), 600e6, 3, 3600, 0, SLIP, 0);
        ArcTradeOrders.Dca memory before_ = arc.getDca(plan);
        watcher.watch(plan, true, 1);
        vm.prank(keeper);
        vm.expectRevert();
        arc.executeDca(plan, address(watcher), _swapData(address(usdc), address(wbtc), 600e6));
        assertEq(abi.encode(arc.getDca(plan)), abi.encode(before_), "nothing about the plan changed");
    }

    function test_a_batch_item_whose_swap_fails_stays_open() public {
        uint256 id = _limitSellBtc(60_000);
        watcher.watch(id, false, 1);
        uint256[] memory ids = new uint256[](1);
        address[] memory targets = new address[](1);
        bytes[] memory datas = new bytes[](1);
        (ids[0], targets[0], datas[0]) = (id, address(watcher), _swapData(address(wbtc), address(usdc), BTC_AMT));
        vm.prank(keeper);
        assertEq(arc.executeMany(ids, targets, datas), 0);
        assertEq(uint8(arc.getOrder(id).status), uint8(ArcTradeOrders.Status.OPEN));
    }

    // ---------------------------------------------------------------- the escrow cap

    function _cap(address token, uint256 amount) internal {
        vm.prank(owner);
        arc.setEscrowCap(token, amount);
    }

    function test_with_no_cap_set_deposits_are_unlimited() public {
        assertEq(arc.escrowCap(address(usdc)), 0);
        vm.prank(alice);
        arc.createDca(address(wbtc), 100_000_000e6, 3, 3600, 0, SLIP, 0);
    }

    function test_the_cap_bounds_the_total_held_and_cancelling_frees_room() public {
        vm.expectEmit(true, false, false, true);
        emit ArcTradeOrders.EscrowCapSet(address(usdc), 1_000e6);
        _cap(address(usdc), 1_000e6);

        vm.prank(alice);
        uint256 first = arc.createOrder(_p(address(wbtc), S_BUY, T_LIMIT, 700e6, 50_000e18, 0, 0));
        // Another account, a different kind of deposit: the cap counts the whole contract, not one user.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ArcTradeOrders.EscrowCapExceeded.selector, address(usdc), 1_000e6));
        arc.createDca(address(wbtc), 301e6, 1, 3600, 0, SLIP, 0);
        vm.prank(bob);
        arc.createDca(address(wbtc), 300e6, 1, 3600, 0, SLIP, 0); // exactly to the cap

        vm.prank(alice);
        arc.cancelOrder(first);
        vm.prank(bob);
        arc.createOrder(_p(address(wbtc), S_BUY, T_LIMIT, 700e6, 50_000e18, 0, 0));
    }

    function test_each_token_has_its_own_cap() public {
        _cap(address(wbtc), BTC_AMT);
        _limitSellBtc(70_000);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ArcTradeOrders.EscrowCapExceeded.selector, address(wbtc), BTC_AMT));
        arc.createOrder(_p(address(wbtc), S_SELL, T_LIMIT, 1, 70_000e18, 0, 0));
        vm.prank(bob);
        arc.createOrder(_p(address(weth), S_SELL, T_LIMIT, ETH_AMT, 4_000e18, 0, 0));
    }

    function test_lowering_the_cap_under_what_is_held_blocks_only_new_deposits() public {
        uint256 id = _limitSellBtc(59_000);
        vm.prank(alice);
        uint256 plan = arc.createDca(address(wbtc), 600e6, 3, 3600, 0, SLIP, 0);
        _cap(address(wbtc), 1);
        _cap(address(usdc), 1);

        _execMarket(id); // executions go on
        (uint256 price,) = arc.currentPrice(address(wbtc));
        dex.setRate(arc.baseForQuote(address(wbtc), 600e6, price), 600e6);
        vm.prank(keeper);
        arc.executeDca(plan, address(dex), _swapData(address(usdc), address(wbtc), 600e6));
        vm.prank(alice);
        arc.cancelDca(plan); // and refunds always work
        vm.prank(alice);
        vm.expectRevert();
        arc.createOrder(_p(address(wbtc), S_SELL, T_LIMIT, BTC_AMT, 70_000e18, 0, 0));
        _cap(address(usdc), 0);
        _cap(address(wbtc), 0);
        _limitSellBtc(70_000);
    }

    function test_only_the_owner_sets_the_cap() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        arc.setEscrowCap(address(usdc), 1);
    }

    function testFuzz_the_contract_never_takes_in_more_than_the_cap(uint96 cap, uint96 a, uint96 b) public {
        cap = uint96(bound(cap, 1, 1e12));
        a = uint96(bound(a, 1, 1e12));
        b = uint96(bound(b, 1, 1e12));
        _cap(address(usdc), cap);
        for (uint256 i; i < 2; ++i) {
            vm.prank(i == 0 ? alice : bob);
            try arc.createOrder(_p(address(wbtc), S_BUY, T_LIMIT, i == 0 ? a : b, 50_000e18, 0, 0)) {} catch {}
            assertLe(usdc.balanceOf(address(arc)), cap);
        }
        uint256 expected = (a <= cap ? a : 0);
        expected += (b <= cap - expected ? b : 0);
        assertEq(usdc.balanceOf(address(arc)), expected);
    }

    function test_the_protocol_fee_cannot_be_pointed_at_the_orders_contract() public {
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setTreasury(address(arc));
    }
}
