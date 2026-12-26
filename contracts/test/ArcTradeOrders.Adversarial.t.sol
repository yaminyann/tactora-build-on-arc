// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, console2} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ArcTradeOrders} from "../ArcTradeOrders.sol";
import {MockERC20, MockAggregator, MockSwapTarget} from "./ArcTradeMocks.sol";
import {ArcTradeOrdersTestBase} from "./ArcTradeOrders.Base.t.sol";

/// @dev A swap target that was allowlisted and turned out to be hostile: the worst a router or a keeper's calldata can do.
///      It short-pays, over-pulls, pulls too little, reverts, and calls back into the order contract.
contract HostileSwapTarget {
    enum Mode { PAY, PULL_LESS, PULL_MORE, REFUND_INPUT, REVERT, REENTER }

    Mode public mode;
    uint256 public out;
    address public victim;
    bytes public payload;
    uint256 public reentries;
    uint256 public reentriesThatSucceeded;

    function configure(Mode m, uint256 out_, address victim_, bytes calldata payload_) external {
        mode = m;
        out = out_;
        victim = victim_;
        payload = payload_;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn) external {
        require(mode != Mode.REVERT, "hostile");
        uint256 pull = amountIn;
        if (mode == Mode.PULL_LESS && amountIn != 0) pull = amountIn - 1;
        if (mode == Mode.PULL_MORE) pull = amountIn + 1; // the approval is exact, so this reverts
        IERC20(tokenIn).transferFrom(msg.sender, address(this), pull);
        if (mode == Mode.REFUND_INPUT) IERC20(tokenIn).transfer(msg.sender, 1);
        if (mode == Mode.REENTER) {
            ++reentries;
            (bool ok,) = victim.call(payload);
            if (ok) ++reentriesThatSucceeded;
        }
        IERC20(tokenOut).transfer(msg.sender, out);
    }
}

/// @dev Three traders, a keeper, an attacker and the owner doing things in random order. Anything that should be impossible
///      is recorded in `violation`, which the invariant test reads (a failed assert inside a handler could be swallowed).
contract AdversarialHandler is Test {
    uint256 private constant BPS = 10_000;

    struct World {
        ArcTradeOrders arc;
        MockERC20 usdc;
        MockERC20 wbtc;
        MockERC20 weth;
        MockAggregator usdcFeed;
        MockAggregator btcFeed;
        MockAggregator ethFeed;
        MockSwapTarget dex;
        HostileSwapTarget hostile;
        address owner;
        address treasury;
        address keeper;
        address attacker;
    }

    World internal w;
    address[3] public users;

    string public violation;
    mapping(uint256 => uint256) public orderFills;
    mapping(uint256 => uint256) public dcaBudget;
    mapping(uint256 => uint256) public dcaFirst;
    bytes32[] internal queued;

    // Reach counters: a run that never does anything proves nothing.
    uint256 public createdOrders;
    uint256 public createdDcas;
    uint256 public honestFills;
    uint256 public hostileFills;
    uint256 public ocoFills;
    uint256 public buyFills;
    uint256 public dcaFills;
    uint256 public batchFills;
    uint256 public hostileAttempts;
    uint256 public drainAttempts;

    constructor(World memory w_) {
        w = w_;
        users = [makeAddr("t1"), makeAddr("t2"), makeAddr("t3")];
        for (uint256 i; i < users.length; ++i) {
            vm.startPrank(users[i]);
            w.usdc.approve(address(w.arc), type(uint256).max);
            w.wbtc.approve(address(w.arc), type(uint256).max);
            w.weth.approve(address(w.arc), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ------------------------------------------------------------------ helpers

    function _fail(string memory why) internal {
        if (bytes(violation).length == 0) violation = why;
    }

    function _touch() internal {
        w.usdcFeed.setUpdatedAt(block.timestamp);
        w.btcFeed.setUpdatedAt(block.timestamp);
        w.ethFeed.setUpdatedAt(block.timestamp);
    }

    function _base(uint256 seed) internal view returns (MockERC20) {
        return seed % 2 == 0 ? w.wbtc : w.weth;
    }

    function _user(uint256 seed) internal view returns (address) {
        return users[seed % users.length];
    }

    function _orderId(uint256 seed) internal view returns (uint256) {
        uint256 n = w.arc.nextOrderId();
        return n == 1 ? 0 : bound(seed, 1, n - 1);
    }

    /// @dev The newest orders are the likeliest to still be open, so executions mostly aim there.
    function _openOrderId(uint256 seed) internal view returns (uint256) {
        uint256 n = w.arc.nextOrderId();
        if (n == 1) return 0;
        uint256 start = bound(seed, 1, n - 1);
        for (uint256 i; i < n - 1; ++i) {
            uint256 id = 1 + (start - 1 + i) % (n - 1);
            ArcTradeOrders.Order memory o = w.arc.getOrder(id);
            if (o.status == ArcTradeOrders.Status.OPEN && block.timestamp < o.expiry) return id;
        }
        return 0;
    }

    function _liveDcaId(uint256 seed) internal view returns (uint256) {
        uint256 n = w.arc.nextDcaId();
        if (n == 1) return 0;
        uint256 start = bound(seed, 1, n - 1);
        for (uint256 i; i < n - 1; ++i) {
            uint256 id = 1 + (start - 1 + i) % (n - 1);
            if (w.arc.getDca(id).status == ArcTradeOrders.DcaStatus.ACTIVE) return id;
        }
        return 0;
    }

    function _dcaId(uint256 seed) internal view returns (uint256) {
        uint256 n = w.arc.nextDcaId();
        return n == 1 ? 0 : bound(seed, 1, n - 1);
    }

    function _convert(address base, bool buy, uint256 amount, uint256 price) internal view returns (uint256) {
        return buy ? w.arc.baseForQuote(base, amount, price) : w.arc.quoteForBase(base, amount, price);
    }

    /// @dev What the router is paid: the whole input, less the USDC fees when USDC is being spent.
    function _swapIn(bool spendsQuote, uint256 amountIn) internal view returns (uint256) {
        if (!spendsQuote) return amountIn;
        return amountIn - amountIn * w.arc.platformFeeBps() / BPS - Math.min(w.arc.keeperFlatFee(), amountIn / 10);
    }

    // ------------------------------------------------------------------ market

    function movePrice(uint256 seed) external {
        w.btcFeed.set(int256(bound(seed, 30_000e8, 120_000e8)));
        w.ethFeed.set(int256(bound(seed >> 128, 1_500e8, 6_000e8)));
        _touch();
    }

    function warp(uint256 seed) external {
        skip(bound(seed, 1, 6 hours));
        _touch();
    }

    // ------------------------------------------------------------------ traders

    function createOrder(uint256 seed, uint256 amt) external {
        _touch();
        address who = _user(seed >> 32);
        MockERC20 base = _base(seed);
        (uint256 price,) = w.arc.currentPrice(address(base));
        ArcTradeOrders.CreateParams memory p;
        p.base = address(base);
        p.maxSlippageBps = uint16(100 + (seed >> 40) % 900);
        p.expiry = uint40(block.timestamp + 1 days + ((seed >> 16) % 7 days));
        uint256 kind = (seed >> 8) % 8;
        if (kind >= 6) {
            p.side = ArcTradeOrders.Side.BUY;
            p.orderType = ArcTradeOrders.OrderType.LIMIT;
            p.triggerPrice = price * (100 + (seed >> 48) % 10) / 100;
            p.amountIn = bound(amt, 1e6, 1e12);
            w.usdc.mint(who, p.amountIn);
        } else {
            p.side = ArcTradeOrders.Side.SELL;
            p.amountIn = bound(amt, address(base) == address(w.wbtc) ? 1e4 : 1e15, address(base) == address(w.wbtc) ? 5e8 : 100e18);
            base.mint(who, p.amountIn);
            if (kind == 0) {
                p.orderType = ArcTradeOrders.OrderType.LIMIT;
                p.triggerPrice = price * 103 / 100;
            } else if (kind == 1) {
                p.orderType = ArcTradeOrders.OrderType.STOP_LOSS;
                p.triggerPrice = price * 90 / 100;
            } else if (kind == 2) {
                p.orderType = ArcTradeOrders.OrderType.TAKE_PROFIT;
                p.triggerPrice = price * 108 / 100;
            } else if (kind == 3) {
                p.orderType = ArcTradeOrders.OrderType.STOP_LIMIT;
                p.triggerPrice = price * 90 / 100;
                p.limitPrice = price * 85 / 100;
            } else if (kind == 4) {
                p.orderType = ArcTradeOrders.OrderType.TRAILING_STOP;
                p.trailBps = 500;
            } else {
                p.orderType = ArcTradeOrders.OrderType.OCO;
                p.triggerPrice = price * 90 / 100;
                p.limitPrice = price * 110 / 100;
            }
        }
        vm.prank(who);
        try w.arc.createOrder(p) {
            ++createdOrders;
        } catch {}
    }

    function createDca(uint256 seed, uint256 amt, uint256 n) external {
        _touch();
        address who = _user(seed >> 32);
        uint256 per = bound(amt, 1e6, 1e10);
        uint16 buys = uint16(bound(n, 1, 10));
        uint32 interval = uint32(3600 + (seed >> 8) % 12 hours);
        w.usdc.mint(who, per * buys);
        vm.prank(who);
        try w.arc.createDca(address(_base(seed)), per, buys, interval, 0, uint16(100 + (seed >> 40) % 900), 0) returns (uint256 id) {
            dcaBudget[id] = per * buys;
            dcaFirst[id] = block.timestamp;
            ++createdDcas;
        } catch {}
    }

    function cancel(uint256 seed) external {
        uint256 id = _orderId(seed);
        if (id == 0) return;
        ArcTradeOrders.Order memory o = w.arc.getOrder(id);
        if (seed % 4 != 0) return; // cancel less often than the rest, so orders live long enough to fill
        vm.prank(o.owner);
        try w.arc.cancelOrder(id) {
            if (o.status != ArcTradeOrders.Status.OPEN) _fail("a closed order was cancelled");
        } catch {
            if (o.status == ArcTradeOrders.Status.OPEN) _fail("an owner could not cancel an open order");
        }
    }

    function expire(uint256 seed) external {
        uint256 id = _orderId(seed);
        if (id == 0) return;
        ArcTradeOrders.Order memory o = w.arc.getOrder(id);
        try w.arc.expireOrder(id) {
            if (o.status != ArcTradeOrders.Status.OPEN || block.timestamp < o.expiry) _fail("expired too early or twice");
        } catch {
            if (o.status == ArcTradeOrders.Status.OPEN && block.timestamp >= o.expiry) _fail("an expired order was not refundable");
        }
    }

    function poke(uint256 seed) external {
        uint256 id = _openOrderId(seed);
        _touch();
        if (id == 0) return;
        try w.arc.pokeTrailing(id) {} catch {}
        try w.arc.activateStop(id) {} catch {}
    }

    function dcaControl(uint256 seed) external {
        uint256 id = _dcaId(seed);
        if (id == 0) return;
        ArcTradeOrders.Dca memory d = w.arc.getDca(id);
        bool live = d.status == ArcTradeOrders.DcaStatus.ACTIVE || d.status == ArcTradeOrders.DcaStatus.PAUSED;
        uint256 what = (seed >> 64) % 8;
        vm.prank(d.owner);
        if (what < 3) {
            try w.arc.pauseDca(id) {} catch {}
        } else if (what < 7) {
            try w.arc.resumeDca(id) {} catch {}
        } else {
            try w.arc.cancelDca(id) {
                if (!live) _fail("a finished plan was cancelled");
            } catch {
                if (live) _fail("an owner could not cancel a live plan");
            }
        }
    }

    // ------------------------------------------------------------------ keeper

    struct Balances {
        uint256 contractIn;
        uint256 contractOut;
        uint256 userOut;
        uint256 keeperUsdc;
        uint256 keeperOut;
        uint256 treasuryUsdc;
    }

    function _snap(address tIn, address tOut, address who, address by) internal view returns (Balances memory b) {
        b.contractIn = IERC20(tIn).balanceOf(address(w.arc));
        b.contractOut = IERC20(tOut).balanceOf(address(w.arc));
        b.userOut = IERC20(tOut).balanceOf(who);
        b.keeperUsdc = w.usdc.balanceOf(by);
        b.keeperOut = IERC20(tOut).balanceOf(by);
        b.treasuryUsdc = w.usdc.balanceOf(w.treasury);
    }

    /// @dev The exact fee identity of one fill. `gross` is what the router paid back.
    function _checkFill(Balances memory b, address tIn, address tOut, address who, address by, uint256 amountIn, uint256 gross) internal {
        bool sell = tOut == address(w.usdc);
        Balances memory a = _snap(tIn, tOut, who, by);
        uint256 leg = sell ? gross : amountIn; // the USDC side of the trade
        uint256 platform = leg * w.arc.platformFeeBps() / BPS;
        uint256 flat = Math.min(w.arc.keeperFlatFee(), leg / 10);
        uint256 keeperCut = gross * w.arc.keeperFeeBps() / BPS;
        uint256 net = a.userOut - b.userOut;

        if (b.contractIn - a.contractIn != amountIn) _fail("a fill took more or less than the order escrowed");
        if (a.contractOut != b.contractOut) _fail("output was left in the contract");
        if (a.treasuryUsdc - b.treasuryUsdc != platform) _fail("the protocol fee is not the published share of the USDC leg");
        if (a.keeperUsdc - b.keeperUsdc != flat + (sell ? keeperCut : 0)) _fail("the keeper was paid more or less than its fee");
        if (!sell && a.keeperOut - b.keeperOut != keeperCut) _fail("the keeper's coin fee is wrong");
        if (net != gross - keeperCut - (sell ? platform + flat : 0)) _fail("the trader did not get everything but the fees");
    }

    function fill(uint256 seed, uint256 outBps) external {
        uint256 id = _openOrderId(seed);
        if (id != 0) _fill(id, outBps, false, seed);
    }

    /// @dev Moves the order's feed so that it is triggered, then fills it.
    function triggerAndFill(uint256 seed, uint256 outBps) external {
        uint256 id = _openOrderId(seed);
        if (id == 0) return;
        _trigger(id, seed);
        _fill(id, outBps, false, seed);
    }

    /// @dev The same, through the hostile router, run by the attacker.
    function hostileFill(uint256 seed, uint256 outBps) external {
        uint256 id = _openOrderId(seed);
        if (id == 0) return;
        _trigger(id, seed);
        _fill(id, outBps, true, seed);
    }

    function _trigger(uint256 id, uint256 seed) internal {
        ArcTradeOrders.Order memory o = w.arc.getOrder(id);
        uint256 target;
        ArcTradeOrders.OrderType t = o.orderType;
        if (t == ArcTradeOrders.OrderType.LIMIT) {
            target = o.side == ArcTradeOrders.Side.BUY ? o.triggerPrice * 99 / 100 : o.triggerPrice * 101 / 100;
        } else if (t == ArcTradeOrders.OrderType.TAKE_PROFIT) {
            target = o.triggerPrice * 101 / 100;
        } else if (t == ArcTradeOrders.OrderType.TRAILING_STOP) {
            target = o.peakPrice * 90 / 100;
        } else if (t == ArcTradeOrders.OrderType.OCO && (seed >> 200) % 2 == 0) {
            target = o.limitPrice * 101 / 100;
        } else {
            target = o.triggerPrice * 99 / 100;
        }
        int256 answer = int256(target / 1e10);
        if (answer == 0) return;
        (o.base == address(w.wbtc) ? w.btcFeed : w.ethFeed).set(answer);
        _touch();
    }

    function _fill(uint256 id, uint256 outBps, bool hostileRun, uint256 seed) internal {
        _touch();
        ArcTradeOrders.Order memory o = w.arc.getOrder(id);
        bool buy = o.side == ArcTradeOrders.Side.BUY;
        address tIn = buy ? address(w.usdc) : o.base;
        address tOut = buy ? o.base : address(w.usdc);
        (uint256 price,) = w.arc.currentPrice(o.base);
        uint256 market = _convert(o.base, buy, o.amountIn, price);
        uint256 swapIn = _swapIn(buy, o.amountIn);
        uint256 gross = market * bound(outBps, 9_700, 11_500) / BPS;

        address by = hostileRun ? w.attacker : w.keeper;
        address target = hostileRun ? address(w.hostile) : address(w.dex);
        bytes memory data = abi.encodeCall(MockSwapTarget.swap, (tIn, tOut, swapIn));
        if (hostileRun) {
            ++hostileAttempts;
            // What the hostile router calls back with: fill the same order again, or take it back.
            bytes memory payload = (seed >> 96) % 2 == 0
                ? abi.encodeCall(ArcTradeOrders.execute, (id, target, data))
                : abi.encodeCall(ArcTradeOrders.cancelOrder, (id));
            HostileSwapTarget.Mode mode = HostileSwapTarget.Mode((seed >> 104) % 6);
            w.hostile.configure(mode, gross, address(w.arc), payload);
            IERC20(tOut).balanceOf(address(w.hostile)); // funded in setUp
        } else {
            w.dex.setRate(gross, swapIn);
        }

        Balances memory b = _snap(tIn, tOut, o.owner, by);
        vm.prank(by);
        try w.arc.execute(id, target, data) {
            ++orderFills[id];
            if (orderFills[id] > 1) _fail("an order was filled twice");
            if (hostileRun) ++hostileFills;
            else ++honestFills;
            if (o.orderType == ArcTradeOrders.OrderType.OCO) ++ocoFills;
            if (buy) ++buyFills;
            _checkFill(b, tIn, tOut, o.owner, by, o.amountIn, gross);
            _checkPrice(o, price, IERC20(tOut).balanceOf(o.owner) - b.userOut, swapIn);
            if (w.arc.getOrder(id).status != ArcTradeOrders.Status.EXECUTED) _fail("a filled order is not closed");
        } catch {}
        if (w.hostile.reentriesThatSucceeded() != 0) _fail("the router got back into the contract");
    }

    /// @dev What the trader was promised: never worse than the oracle less their slippage, nor than their own price.
    function _checkPrice(ArcTradeOrders.Order memory o, uint256 price, uint256 net, uint256 swapIn) internal {
        bool buy = o.side == ArcTradeOrders.Side.BUY;
        uint256 floor = _convert(o.base, buy, o.amountIn, price) * (BPS - o.maxSlippageBps) / BPS;
        uint256 own;
        ArcTradeOrders.OrderType t = o.orderType;
        if (t == ArcTradeOrders.OrderType.LIMIT || t == ArcTradeOrders.OrderType.TAKE_PROFIT) own = o.triggerPrice;
        else if (t == ArcTradeOrders.OrderType.STOP_LIMIT) own = o.limitPrice;
        else if (t == ArcTradeOrders.OrderType.OCO && price >= o.limitPrice) own = o.limitPrice;
        if (own != 0) floor = Math.max(floor, _convert(o.base, buy, o.amountIn, own));
        // A buy's promise is about the part that was swapped; the two roundings can cost one smallest unit.
        floor = floor * swapIn / o.amountIn;
        if (net + 1 < floor) _fail("the trader got less than the price they asked for");
    }

    function batchFill(uint256 seed, uint256 outBps) external {
        uint256 id = _openOrderId(seed);
        if (id == 0) return;
        _trigger(id, seed);
        ArcTradeOrders.Order memory o = w.arc.getOrder(id);
        bool buy = o.side == ArcTradeOrders.Side.BUY;
        (uint256 price,) = w.arc.currentPrice(o.base);
        uint256 swapIn = _swapIn(buy, o.amountIn);
        w.dex.setRate(_convert(o.base, buy, o.amountIn, price) * bound(outBps, 9_800, 11_500) / BPS, swapIn);
        bytes memory data = abi.encodeCall(MockSwapTarget.swap, (buy ? address(w.usdc) : o.base, buy ? o.base : address(w.usdc), swapIn));
        // The same order twice in one batch: it may fill once.
        uint256[] memory ids = new uint256[](2);
        address[] memory targets = new address[](2);
        bytes[] memory datas = new bytes[](2);
        (ids[0], ids[1]) = (id, id);
        (targets[0], targets[1]) = (address(w.dex), address(w.dex));
        (datas[0], datas[1]) = (data, data);
        vm.prank(w.keeper);
        try w.arc.executeMany(ids, targets, datas) returns (uint256 done) {
            if (done > 1) _fail("one batch filled an order twice");
            if (done == 1) {
                ++orderFills[id];
                ++batchFills;
                if (orderFills[id] > 1) _fail("an order was filled twice");
            }
        } catch {}
    }

    function fillDca(uint256 seed, uint256 outBps) external {
        uint256 id = _liveDcaId(seed);
        if (id == 0) return;
        ArcTradeOrders.Dca memory d = w.arc.getDca(id);
        if (block.timestamp < d.nextExecution && seed % 2 == 0) vm.warp(d.nextExecution);
        _touch();
        (uint256 price,) = w.arc.currentPrice(d.base);
        uint256 amountIn = Math.min(d.amountPerBuy, d.budgetRemaining);
        uint256 market = w.arc.baseForQuote(d.base, amountIn, price);
        uint256 swapIn = _swapIn(true, amountIn);
        uint256 gross = market * bound(outBps, 9_000, 11_500) / BPS;
        w.dex.setRate(gross, swapIn);
        Balances memory b = _snap(address(w.usdc), d.base, d.owner, w.keeper);
        vm.prank(w.keeper);
        try w.arc.executeDca(id, address(w.dex), abi.encodeCall(MockSwapTarget.swap, (address(w.usdc), d.base, swapIn))) {
            ++dcaFills;
            _checkFill(b, address(w.usdc), d.base, d.owner, w.keeper, amountIn, gross);
            uint256 net = IERC20(d.base).balanceOf(d.owner) - b.userOut;
            if (net + 1 < market * (BPS - d.maxSlippageBps) / BPS * swapIn / amountIn) _fail("a DCA buy paid too much");
        } catch {}
    }

    // ------------------------------------------------------------------ attacker

    /// @dev Every one of these must fail.
    function steal(uint256 seed) external {
        uint256 id = _openOrderId(seed);
        uint256 plan = _liveDcaId(seed);
        ++drainAttempts;
        vm.startPrank(w.attacker);
        if (id != 0) {
            try w.arc.cancelOrder(id) { _fail("a stranger cancelled an order"); } catch {}
            try w.arc.executeFor(id, address(w.hostile), "", w.attacker) { _fail("executeFor is open"); } catch {}
            // A token is not a swap target: the contract must not call it with the keeper's data.
            try w.arc.execute(id, address(w.usdc), abi.encodeCall(IERC20.transfer, (w.attacker, 1))) {
                _fail("a token was used as a router");
            } catch {}
        }
        if (plan != 0) {
            try w.arc.cancelDca(plan) { _fail("a stranger cancelled a plan"); } catch {}
            try w.arc.pauseDca(plan) { _fail("a stranger paused a plan"); } catch {}
        }
        try w.arc.setTreasury(w.attacker) { _fail("a stranger moved the treasury"); } catch {}
        try w.arc.setKeeper(w.attacker, true) { _fail("a stranger named a keeper"); } catch {}
        try w.arc.queueSwapTarget(address(w.hostile), true) { _fail("a stranger queued a router"); } catch {}
        try w.arc.unpause() { _fail("a stranger unpaused"); } catch {}
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ owner

    function ownerAction(uint256 seed, uint256 value) external {
        uint256 what = seed % 10;
        vm.startPrank(w.owner);
        if (what == 0) {
            if (w.arc.paused()) w.arc.unpause();
            else if ((seed >> 8) % 4 == 0) w.arc.pause();
        } else if (what == 1) {
            w.arc.setEscrowCap((seed >> 8) % 2 == 0 ? address(w.usdc) : address(w.wbtc), (seed >> 16) % 4 == 0 ? value % 1e13 : 0);
        } else if (what == 2) {
            w.arc.setKeeperAllowlistEnabled((seed >> 8) % 4 == 0);
            w.arc.setKeeper(w.keeper, true);
        } else if (what == 3 && (seed >> 8) % 4 == 0) {
            w.arc.setPlatformFeeBps(uint16(value % (uint256(w.arc.platformFeeBps()) + 1)));
        } else if (what == 4 && w.arc.platformFeeBps() < 300) {
            queued.push(w.arc.queueParam(w.arc.KIND_PLATFORM_FEE(), 300));
        } else if (what == 5 && queued.length != 0) {
            try w.arc.applyConfig(queued[value % queued.length]) {} catch {}
        } else if (what == 6) {
            if (w.arc.paused()) w.arc.unpause();
        }
        vm.stopPrank();
        _touch();
    }

    // ------------------------------------------------------------------ end of a run

    /// @dev With the contract paused, every open order and live plan is taken back by its owner.
    function unwind() external {
        vm.startPrank(w.owner);
        if (!w.arc.paused()) w.arc.pause();
        w.arc.disableToken(address(w.wbtc));
        w.arc.disableToken(address(w.weth));
        vm.stopPrank();
        for (uint256 id = 1; id < w.arc.nextOrderId(); ++id) {
            ArcTradeOrders.Order memory o = w.arc.getOrder(id);
            if (o.status != ArcTradeOrders.Status.OPEN) continue;
            vm.prank(o.owner);
            w.arc.cancelOrder(id);
        }
        for (uint256 id = 1; id < w.arc.nextDcaId(); ++id) {
            ArcTradeOrders.Dca memory d = w.arc.getDca(id);
            if (d.status != ArcTradeOrders.DcaStatus.ACTIVE && d.status != ArcTradeOrders.DcaStatus.PAUSED) continue;
            vm.prank(d.owner);
            w.arc.cancelDca(id);
        }
    }
}

/// forge-config: default.invariant.runs = 96
/// forge-config: default.invariant.depth = 320
/// forge-config: default.invariant.fail-on-revert = false
contract ArcTradeOrdersAdversarialInvariantTest is ArcTradeOrdersTestBase {
    AdversarialHandler internal handler;
    HostileSwapTarget internal hostile;
    address internal treasury = makeAddr("treasury");
    address internal attacker = makeAddr("attacker");

    function setUp() public override {
        super.setUp();
        hostile = new HostileSwapTarget();
        _allow(address(hostile));

        // Every fee at its ceiling.
        vm.startPrank(owner);
        arc.setTreasury(treasury);
        bytes32 a = arc.queueParam(arc.KIND_PLATFORM_FEE(), arc.MAX_PLATFORM_FEE_BPS());
        bytes32 b = arc.queueParam(arc.KIND_KEEPER_FEE(), arc.MAX_KEEPER_FEE_BPS());
        bytes32 c = arc.queueParam(arc.KIND_KEEPER_FLAT_FEE(), arc.MAX_KEEPER_FLAT_FEE());
        skip(DELAY);
        arc.applyConfig(a);
        arc.applyConfig(b);
        arc.applyConfig(c);
        vm.stopPrank();
        _touch();

        for (uint256 i; i < 2; ++i) {
            address t = i == 0 ? address(dex) : address(hostile);
            usdc.mint(t, 1e22);
            wbtc.mint(t, 1e22);
            weth.mint(t, 1e30);
        }

        handler = new AdversarialHandler(
            AdversarialHandler.World(arc, usdc, wbtc, weth, usdcFeed, btcFeed, ethFeed, dex, hostile, owner, treasury, keeper, attacker)
        );
        targetContract(address(handler));
        bytes4[] memory sel = new bytes4[](19);
        sel[0] = AdversarialHandler.movePrice.selector;
        sel[1] = AdversarialHandler.warp.selector;
        sel[2] = AdversarialHandler.createOrder.selector;
        sel[3] = AdversarialHandler.createOrder.selector; // twice: there must be orders to fill
        sel[4] = AdversarialHandler.createDca.selector;
        sel[5] = AdversarialHandler.cancel.selector;
        sel[6] = AdversarialHandler.expire.selector;
        sel[7] = AdversarialHandler.poke.selector;
        sel[8] = AdversarialHandler.dcaControl.selector;
        sel[9] = AdversarialHandler.fill.selector;
        sel[10] = AdversarialHandler.triggerAndFill.selector;
        sel[11] = AdversarialHandler.hostileFill.selector;
        sel[12] = AdversarialHandler.batchFill.selector;
        sel[13] = AdversarialHandler.fillDca.selector;
        sel[14] = AdversarialHandler.steal.selector;
        sel[15] = AdversarialHandler.ownerAction.selector;
        sel[16] = AdversarialHandler.triggerAndFill.selector;
        sel[17] = AdversarialHandler.hostileFill.selector;
        sel[18] = AdversarialHandler.createOrder.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sel}));
    }

    function _owed(address token) internal view returns (uint256 sum) {
        for (uint256 id = 1; id < arc.nextOrderId(); ++id) {
            ArcTradeOrders.Order memory o = arc.getOrder(id);
            if (o.status != ArcTradeOrders.Status.OPEN) continue;
            if ((o.side == S_BUY ? address(usdc) : o.base) == token) sum += o.amountIn;
        }
        if (token != address(usdc)) return sum;
        for (uint256 id = 1; id < arc.nextDcaId(); ++id) {
            ArcTradeOrders.Dca memory d = arc.getDca(id);
            if (d.status == ArcTradeOrders.DcaStatus.ACTIVE || d.status == ArcTradeOrders.DcaStatus.PAUSED) sum += d.budgetRemaining;
        }
    }

    /// @dev Fees are sent in the same transaction, so the whole identity is: balance == what open orders and plans are owed.
    function invariant_SolvencyIsExact() public view {
        assertEq(usdc.balanceOf(address(arc)), _owed(address(usdc)), "usdc");
        assertEq(wbtc.balanceOf(address(arc)), _owed(address(wbtc)), "wbtc");
        assertEq(weth.balanceOf(address(arc)), _owed(address(weth)), "weth");
    }

    function invariant_NothingForbiddenHappened() public view {
        assertEq(handler.violation(), "");
    }

    function invariant_NoStandingApprovals() public view {
        address[2] memory targets = [address(dex), address(hostile)];
        for (uint256 i; i < targets.length; ++i) {
            assertEq(usdc.allowance(address(arc), targets[i]), 0);
            assertEq(wbtc.allowance(address(arc), targets[i]), 0);
            assertEq(weth.allowance(address(arc), targets[i]), 0);
        }
    }

    function invariant_DcaNeverOverspendsOrRunsAheadOfSchedule() public view {
        for (uint256 id = 1; id < arc.nextDcaId(); ++id) {
            ArcTradeOrders.Dca memory d = arc.getDca(id);
            assertEq(d.totalSpent, uint256(d.executions) * d.amountPerBuy);
            if (d.status != ArcTradeOrders.DcaStatus.CANCELLED) assertEq(d.totalSpent + d.budgetRemaining, handler.dcaBudget(id));
            assertLe(d.totalSpent, handler.dcaBudget(id));
            assertLe(d.executions, (block.timestamp - handler.dcaFirst(id)) / d.interval + 1);
        }
    }

    function afterInvariant() public {
        handler.unwind();
        assertEq(usdc.balanceOf(address(arc)), 0, "usdc stuck");
        assertEq(wbtc.balanceOf(address(arc)), 0, "wbtc stuck");
        assertEq(weth.balanceOf(address(arc)), 0, "weth stuck");
        if (vm.envOr("INVARIANT_REACH", false)) {
            console2.log("orders", handler.createdOrders(), "plans", handler.createdDcas());
            console2.log("fills honest", handler.honestFills(), "hostile", handler.hostileFills());
            console2.log("fills oco", handler.ocoFills(), "buy", handler.buyFills());
            console2.log("fills dca", handler.dcaFills(), "batch", handler.batchFills());
            console2.log("hostile attempts", handler.hostileAttempts(), "theft attempts", handler.drainAttempts());
        }
    }
}
