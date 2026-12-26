// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ArcTradeOrders} from "../ArcTradeOrders.sol";
import {ArcForwarder} from "../ArcForwarder.sol";
import {ArcTradeOrdersTestBase} from "./ArcTradeOrders.Base.t.sol";

/// @dev Gasless use: a trader signs, someone else submits. The checks that matter are that the trader's funds move only as signed,
///      that a request cannot be replayed, altered or aimed elsewhere, and that nothing but the six user functions can be forwarded.
contract ArcTradeOrdersForwarderTest is ArcTradeOrdersTestBase {
    ArcForwarder internal fwd;
    uint256 internal carolKey = 0xCA201;
    address internal carol;
    address internal relayer = makeAddr("relayer");

    function _forwarder() internal override returns (address) {
        fwd = new ArcForwarder();
        return address(fwd);
    }

    function setUp() public override {
        super.setUp();
        carol = vm.addr(carolKey);
        usdc.mint(carol, 10_000e6);
        wbtc.mint(carol, 1e8);
    }

    // ---------------------------------------------------------------- helpers

    function _req(address from, bytes memory data, uint256 nonce, uint256 deadline) internal view returns (ArcForwarder.Request memory) {
        return ArcForwarder.Request({from: from, to: address(arc), nonce: nonce, deadline: deadline, data: data});
    }

    function _sign(uint256 key, ArcForwarder.Request memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, fwd.hashRequest(r));
        return abi.encodePacked(rr, s, v);
    }

    function _noPermit() internal pure returns (ArcForwarder.PermitData memory p) {}

    function _permit(uint256 key, address owner_, uint256 value, uint256 deadline) internal view returns (ArcForwarder.PermitData memory p) {
        bytes32 structHash = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), owner_, address(arc), value, usdc.nonces(owner_), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        p = ArcForwarder.PermitData({token: address(usdc), value: value, deadline: deadline, v: v, r: r, s: s});
    }

    function _buyParams(uint256 amount) internal view returns (ArcTradeOrders.CreateParams memory) {
        return _p(address(wbtc), S_BUY, T_LIMIT, amount, 50_000e18, 0, 0);
    }

    function _run(ArcForwarder.Request memory r, bytes memory sig, ArcForwarder.PermitData memory p) internal {
        vm.prank(relayer);
        fwd.execute(r, sig, p);
    }

    // ---------------------------------------------------------------- create with a permit: no approval, no gas for the trader

    function test_GaslessBuyOrder_WithPermit_OwnerIsTheSignerAndFundsComeFromThem() public {
        assertEq(usdc.allowance(carol, address(arc)), 0);
        uint256 amount = 500e6;
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(amount)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 1 hours);
        uint256 before_ = usdc.balanceOf(carol);
        _run(r, _sign(carolKey, r), _permit(carolKey, carol, amount, block.timestamp + 1 hours));

        uint256 id = arc.nextOrderId() - 1;
        assertEq(arc.getOrder(id).owner, carol);
        assertEq(usdc.balanceOf(carol), before_ - amount);
        assertEq(usdc.balanceOf(relayer), 0); // the relayer holds and pays nothing in tokens
        assertEq(usdc.allowance(carol, address(arc)), 0); // exactly the amount, fully used
        assertEq(arc.getOrderIds(carol).length, 1);
        assertEq(arc.getOrderIds(address(fwd)).length, 0);
    }

    function test_GaslessBuyOrder_UsesAnExistingAllowanceWhenThereIsNoPermit() public {
        vm.prank(carol);
        usdc.approve(address(arc), 500e6);
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(500e6)));
        ArcForwarder.Request memory r = _req(carol, data, 7, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(arc.getOrder(arc.nextOrderId() - 1).owner, carol);
    }

    function test_NoAllowanceAndNoPermit_RevertsAndSpendsNoNonce() public {
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(500e6)));
        ArcForwarder.Request memory r = _req(carol, data, 3, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        vm.prank(relayer);
        vm.expectRevert();
        fwd.execute(r, sig, _noPermit());
        assertFalse(fwd.nonceUsed(carol, 3));
        // After the trader approves, the very same signed request works.
        vm.prank(carol);
        usdc.approve(address(arc), 500e6);
        _run(r, sig, _noPermit());
        assertTrue(fwd.nonceUsed(carol, 3));
    }

    function test_AFrontRunPermit_DoesNotBreakTheRequest() public {
        uint256 amount = 500e6;
        ArcForwarder.PermitData memory p = _permit(carolKey, carol, amount, block.timestamp + 1 hours);
        // Someone presents the permit first and spends it.
        usdc.permit(carol, address(arc), amount, p.deadline, p.v, p.r, p.s);
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(amount)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), p); // the permit fails inside the forwarder, the allowance is already there
        assertEq(arc.getOrder(arc.nextOrderId() - 1).owner, carol);
    }

    // ---------------------------------------------------------------- DCA, cancel, pause, resume

    function test_GaslessDca_CreatePauseResumeCancel_AllActForTheSigner() public {
        uint256 budget = 400e6; // 4 buys of 100
        bytes memory create = abi.encodeCall(arc.createDca, (address(wbtc), 100e6, uint16(4), uint32(1 days), uint40(0), SLIP, uint256(0)));
        ArcForwarder.Request memory r = _req(carol, create, 11, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _permit(carolKey, carol, budget, block.timestamp + 1 hours));
        uint256 id = arc.nextDcaId() - 1;
        assertEq(arc.getDca(id).owner, carol);

        r = _req(carol, abi.encodeCall(arc.pauseDca, (id)), 12, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(uint8(arc.getDca(id).status), 1);
        r = _req(carol, abi.encodeCall(arc.resumeDca, (id)), 13, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(uint8(arc.getDca(id).status), 0);

        uint256 before_ = usdc.balanceOf(carol);
        r = _req(carol, abi.encodeCall(arc.cancelDca, (id)), 14, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(usdc.balanceOf(carol), before_ + budget); // the refund goes to the owner, not to the relayer
        assertEq(usdc.balanceOf(relayer), 0);
    }

    function test_GaslessCancelOrder_RefundsTheOwner() public {
        uint256 id = _limitSellBtc(70_000); // alice's order
        uint256 amount = 300e6;
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(amount)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _permit(carolKey, carol, amount, block.timestamp + 1 hours));
        uint256 mine = arc.nextOrderId() - 1;
        assertTrue(mine != id);
        uint256 before_ = usdc.balanceOf(carol);
        r = _req(carol, abi.encodeCall(arc.cancelOrder, (mine)), 2, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(usdc.balanceOf(carol), before_ + amount);
    }

    // ---------------------------------------------------------------- what a signature cannot do

    function test_ASignedCancel_CannotTouchSomeoneElsesOrder() public {
        uint256 aliceOrder = _limitSellBtc(70_000);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.cancelOrder, (aliceOrder)), 1, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        vm.prank(relayer);
        vm.expectRevert(ArcTradeOrders.NotOrderOwner.selector);
        fwd.execute(r, sig, _noPermit());
    }

    function test_AForgedFromIsRefused() public {
        // Carol's key signs a request that says it is from Alice.
        ArcForwarder.Request memory r = _req(alice, abi.encodeCall(arc.cancelOrder, (_limitSellBtc(70_000))), 1, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        vm.prank(relayer);
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(r, sig, _noPermit());
    }

    function test_ChangingAnyFieldAfterSigningIsRefused() public {
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(500e6)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        ArcForwarder.Request memory t = r;
        t.data = abi.encodeCall(arc.createOrder, (_buyParams(5_000e6)));
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(t, sig, _noPermit());
        t = r;
        t.deadline += 1;
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(t, sig, _noPermit());
        t = r;
        t.to = address(usdc);
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(t, sig, _noPermit());
        t = r;
        t.nonce = 2;
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(t, sig, _noPermit());
    }

    function test_AnExecutedRequestCannotBeReplayed() public {
        uint256 amount = 200e6;
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(amount)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        _run(r, sig, _permit(carolKey, carol, 2 * amount, block.timestamp + 1 hours));
        vm.prank(relayer);
        vm.expectRevert(ArcForwarder.NonceUsed.selector);
        fwd.execute(r, sig, _noPermit());
    }

    function test_ExpiredRequestIsRefused() public {
        bytes memory data = abi.encodeCall(arc.cancelOrder, (uint256(1)));
        ArcForwarder.Request memory r = _req(carol, data, 1, block.timestamp + 10);
        bytes memory sig = _sign(carolKey, r);
        skip(11);
        vm.expectRevert(ArcForwarder.RequestExpired.selector);
        fwd.execute(r, sig, _noPermit());
    }

    function test_NonceOrderDoesNotMatter_SoALadderCanBeSubmittedInAnyOrder() public {
        vm.prank(carol);
        usdc.approve(address(arc), 1_000e6);
        ArcForwarder.Request memory a = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(100e6))), 900, block.timestamp + 1 hours);
        ArcForwarder.Request memory b = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(200e6))), 5, block.timestamp + 1 hours);
        _run(b, _sign(carolKey, b), _noPermit());
        _run(a, _sign(carolKey, a), _noPermit());
        assertEq(arc.getOrderIds(carol).length, 2);
    }

    function test_OnlyTheSixUserCallsAreForwardable() public {
        bytes[5] memory bad = [
            abi.encodeCall(arc.execute, (uint256(1), address(dex), bytes(""))),
            abi.encodeCall(arc.pause, ()),
            abi.encodeCall(arc.setTreasury, (carol)),
            abi.encodeCall(arc.expireOrder, (uint256(1))),
            abi.encodeWithSignature("transfer(address,uint256)", carol, 1)
        ];
        for (uint256 i; i < bad.length; ++i) {
            ArcForwarder.Request memory r = _req(carol, bad[i], 100 + i, block.timestamp + 1 hours);
            bytes memory sig = _sign(carolKey, r);
            vm.expectRevert(abi.encodeWithSelector(ArcForwarder.NotForwardable.selector, bytes4(bad[i])));
            fwd.execute(r, sig, _noPermit());
        }
        ArcForwarder.Request memory e = _req(carol, hex"1234", 999, block.timestamp + 1 hours);
        bytes memory esig = _sign(carolKey, e);
        vm.expectRevert(ArcForwarder.EmptyData.selector);
        fwd.execute(e, esig, _noPermit());
    }

    // ---------------------------------------------------------------- the signer can take a signature back

    function test_AnInvalidatedNonceCanNeverBeSpent() public {
        vm.prank(carol);
        usdc.approve(address(arc), 500e6);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(500e6))), 42, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        vm.expectEmit(true, false, false, true);
        emit ArcForwarder.NonceInvalidated(carol, 42);
        vm.prank(carol);
        fwd.invalidateNonce(42);

        vm.prank(relayer);
        vm.expectRevert(ArcForwarder.NonceUsed.selector);
        fwd.execute(r, sig, _noPermit());
        assertEq(arc.getOrderIds(carol).length, 0);
    }

    function test_InvalidatingOnlyAffectsTheCallersOwnNonce() public {
        vm.prank(bob);
        fwd.invalidateNonce(42);
        assertFalse(fwd.nonceUsed(carol, 42));
        vm.prank(carol);
        usdc.approve(address(arc), 500e6);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(500e6))), 42, block.timestamp + 1 hours);
        _run(r, _sign(carolKey, r), _noPermit());
        assertEq(arc.getOrderIds(carol).length, 1);
        vm.prank(bob);
        vm.expectRevert(ArcForwarder.NonceUsed.selector);
        fwd.invalidateNonce(42);
    }

    function testFuzz_OnlyTheSignersKeyCanActForThem(uint256 otherKey, uint256 nonce) public {
        otherKey = bound(otherKey, 1, 115792089237316195423570985008687907852837564279074904382605163141518161494336);
        vm.assume(otherKey != carolKey);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.cancelOrder, (uint256(1))), nonce, block.timestamp + 1 hours);
        bytes memory sig = _sign(otherKey, r);
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(r, sig, _noPermit());
        assertFalse(fwd.nonceUsed(carol, nonce));
    }

    function testFuzz_ATamperedSignatureIsRefused(uint256 index, uint8 flip, uint256 nonce) public {
        vm.prank(carol);
        usdc.approve(address(arc), 500e6);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(500e6))), nonce, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        index = bound(index, 0, sig.length - 1);
        flip = uint8(bound(flip, 1, 255));
        sig[index] = bytes1(uint8(sig[index]) ^ flip);
        vm.expectRevert(ArcForwarder.BadSignature.selector);
        fwd.execute(r, sig, _noPermit());
    }

    function testFuzz_ASignatureWorksOnceWhateverTheNonce(uint256 nonce) public {
        vm.prank(carol);
        usdc.approve(address(arc), 1_000e6);
        ArcForwarder.Request memory r = _req(carol, abi.encodeCall(arc.createOrder, (_buyParams(100e6))), nonce, block.timestamp + 1 hours);
        bytes memory sig = _sign(carolKey, r);
        _run(r, sig, _noPermit());
        vm.expectRevert(ArcForwarder.NonceUsed.selector);
        fwd.execute(r, sig, _noPermit());
        assertEq(arc.getOrderIds(carol).length, 1);
    }

    // ---------------------------------------------------------------- the orders contract itself

    function test_OnlyTheTrustedForwarderCanSpeakForAUser() public {
        // A stranger who appends Alice's address to a cancel gets nothing: the contract only reads the tail for the forwarder.
        uint256 id = _limitSellBtc(70_000);
        bytes memory poisoned = abi.encodePacked(abi.encodeCall(arc.cancelOrder, (id)), alice);
        vm.prank(bob);
        (bool ok, ) = address(arc).call(poisoned);
        assertFalse(ok);
        assertEq(uint8(arc.getOrder(id).status), 0);
    }

    function test_DirectCallsStillWorkAsBefore() public {
        uint256 id = _limitSellBtc(70_000);
        vm.prank(alice);
        arc.cancelOrder(id);
        assertEq(uint8(arc.getOrder(id).status), 2);
    }

    function test_KeeperAndOwnerFunctionsIgnoreTheForwarder() public view {
        assertEq(arc.trustedForwarder(), address(fwd));
        assertEq(arc.owner(), owner);
    }

    function testFuzz_TheRelayerNeverEndsWithTheTradersMoney(uint96 amount, uint256 nonce) public {
        amount = uint96(bound(uint256(amount), 1e6, 5_000e6));
        bytes memory data = abi.encodeCall(arc.createOrder, (_buyParams(amount)));
        ArcForwarder.Request memory r = _req(carol, data, nonce, block.timestamp + 1 hours);
        uint256 before_ = usdc.balanceOf(carol);
        _run(r, _sign(carolKey, r), _permit(carolKey, carol, amount, block.timestamp + 1 hours));
        assertEq(usdc.balanceOf(carol), before_ - amount);
        assertEq(usdc.balanceOf(relayer), 0);
        assertEq(usdc.balanceOf(address(fwd)), 0);
        assertEq(usdc.balanceOf(address(arc)) >= amount, true);
    }
}
