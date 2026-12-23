// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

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

    function test_the_protocol_fee_cannot_be_pointed_at_the_orders_contract() public {
        vm.prank(owner);
        vm.expectRevert(ArcTradeOrders.InvalidParameters.selector);
        arc.setTreasury(address(arc));
    }
}
