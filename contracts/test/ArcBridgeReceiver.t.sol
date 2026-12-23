// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ArcBridgeReceiver, IMessageTransmitterV2} from "../ArcBridgeReceiver.sol";
import {MockERC20} from "./ArcTradeMocks.sol";

/// @dev Behaves like Circle's MessageTransmitterV2 + TokenMessengerV2 for the one thing the receiver relies on: it checks the
///      destination caller, refuses a replay, and mints `amount - feeExecuted` of USDC to the message's mint recipient.
contract MockTransmitter is IMessageTransmitterV2 {
    MockERC20 public immutable usdc;
    mapping(bytes32 => bool) public used;
    bool public refuse;

    constructor(MockERC20 u) {
        usdc = u;
    }

    function setRefuse(bool r) external {
        refuse = r;
    }

    function receiveMessage(bytes calldata message, bytes calldata) external returns (bool) {
        if (refuse) return false;
        bytes32 id = keccak256(message);
        require(!used[id], "nonce already used");
        used[id] = true;
        bytes32 caller = bytes32(message[108:140]);
        require(caller == bytes32(0) || caller == bytes32(uint256(uint160(msg.sender))), "wrong caller");
        address mintRecipient = address(uint160(uint256(bytes32(message[184:216]))));
        uint256 amount = uint256(bytes32(message[216:248]));
        uint256 feeExecuted = uint256(bytes32(message[312:344]));
        usdc.mint(mintRecipient, amount - feeExecuted);
        return true;
    }
}

/// @dev A transmitter that is also the receiver's owner, and tries to empty the receiver while it is minting into it.
contract RescuingTransmitter is IMessageTransmitterV2 {
    MockERC20 public immutable usdc;

    constructor(MockERC20 u) {
        usdc = u;
    }

    function receiveMessage(bytes calldata message, bytes calldata) external returns (bool) {
        usdc.mint(msg.sender, uint256(bytes32(message[216:248])));
        ArcBridgeReceiver(msg.sender).rescue(IERC20(address(usdc)), address(this), 1);
        return true;
    }
}

contract ArcBridgeReceiverTest is Test {
    MockERC20 usdc;
    MockTransmitter transmitter;
    ArcBridgeReceiver receiver;

    address owner = address(0xA11CE);
    address treasury = address(0x7EA5);
    address alice = address(0xA1);
    address bob = address(0xB0B);
    address relayer = address(0xFEE1);

    uint16 constant FEE = 25; // 0.25%
    uint256 nonce;

    function setUp() public {
        usdc = new MockERC20("USD Coin", "USDC", 6);
        transmitter = new MockTransmitter(usdc);
        receiver = new ArcBridgeReceiver(owner, IERC20(address(usdc)), transmitter, treasury, FEE);
    }

    /// A CCTP V2 burn message: 148-byte header, 228-byte burn body, then the hook data.
    function _message(address mintRecipient, address destCaller, uint256 amount, uint256 feeExecuted, bytes memory hook) internal returns (bytes memory) {
        nonce++;
        bytes memory header = abi.encodePacked(
            uint32(1), // version
            uint32(6), // source domain
            uint32(26), // destination domain
            bytes32(nonce), // nonce
            bytes32(uint256(uint160(address(0x1111)))), // sender (token messenger on the source)
            bytes32(uint256(uint160(address(0x2222)))), // recipient (token messenger on Arc)
            bytes32(uint256(uint160(destCaller))), // destination caller
            uint32(1000), // min finality
            uint32(1000) // finality executed
        );
        bytes memory body = abi.encodePacked(
            uint32(1), // burn message version
            bytes32(uint256(uint160(address(0x3333)))), // burn token
            bytes32(uint256(uint160(mintRecipient))),
            amount,
            bytes32(uint256(uint160(alice))), // message sender
            uint256(feeExecuted), // max fee
            uint256(feeExecuted), // fee executed
            uint256(0) // expiration
        );
        assertEq(header.length, 148);
        assertEq(body.length, 228);
        return bytes.concat(header, body, hook);
    }

    function _hook(address to, uint16 maxFeeBps) internal pure returns (bytes memory) {
        return abi.encode(to, maxFeeBps);
    }

    function _deposit(address to, uint256 amount, uint256 circleFee, uint16 maxFeeBps) internal returns (bytes memory) {
        return _message(address(receiver), address(receiver), amount, circleFee, _hook(to, maxFeeBps));
    }

    // ---------------------------------------------------------------- the happy path

    function test_finish_pays_recipient_net_and_treasury_the_fee() public {
        bytes memory m = _deposit(alice, 1_000e6, 0, 100);
        vm.prank(relayer);
        (address to, uint256 net) = receiver.finish(m, "");
        assertEq(to, alice);
        assertEq(net, 1_000e6 - 2_500_000); // 0.25% of 1,000 is 2.5
        assertEq(usdc.balanceOf(alice), 997_500_000);
        assertEq(usdc.balanceOf(treasury), 2_500_000);
        assertEq(usdc.balanceOf(address(receiver)), 0, "the contract holds nothing afterwards");
    }

    function test_the_fee_is_taken_after_circles_own_fast_fee() public {
        // 1,000 burned, Circle took 0.3, so 999.7 was minted and the platform fee is 0.25% of that.
        bytes memory m = _deposit(alice, 1_000e6, 300_000, 100);
        receiver.finish(m, "");
        uint256 minted = 999_700_000;
        uint256 fee = (minted * 25) / 10_000;
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(alice), minted - fee);
    }

    function test_the_event_carries_the_split() public {
        bytes memory m = _deposit(bob, 400e6, 0, 100);
        vm.expectEmit(true, true, false, true);
        emit ArcBridgeReceiver.Delivered(bob, relayer, 400e6, 1_000_000, 399_000_000, 25);
        vm.prank(relayer);
        receiver.finish(m, "");
    }

    function test_the_depositor_can_finish_it_too_and_who_calls_changes_nothing() public {
        bytes memory m = _deposit(alice, 50e6, 0, 100);
        vm.prank(alice);
        receiver.finish(m, "");
        assertEq(usdc.balanceOf(alice), 50e6 - (50e6 * 25) / 10_000);
    }

    // ---------------------------------------------------------------- the fee is an owner setting, no redeploy

    function test_owner_changes_the_fee_without_redeploying() public {
        vm.prank(owner);
        receiver.setFeeBps(50);
        assertEq(receiver.feeBps(), 50);
        receiver.finish(_deposit(alice, 1_000e6, 0, 100), "");
        assertEq(usdc.balanceOf(treasury), 5_000_000);
        vm.prank(owner);
        receiver.setFeeBps(0);
        receiver.finish(_deposit(alice, 1_000e6, 0, 100), "");
        assertEq(usdc.balanceOf(treasury), 5_000_000, "a zero fee takes nothing");
        assertEq(usdc.balanceOf(alice), 1_995_000_000);
    }

    function test_the_fee_has_a_ceiling_in_the_code() public {
        assertEq(receiver.MAX_FEE_BPS(), 100);
        vm.startPrank(owner);
        receiver.setFeeBps(100);
        vm.expectRevert(ArcBridgeReceiver.FeeTooHigh.selector);
        receiver.setFeeBps(101);
        vm.stopPrank();
    }

    function test_only_the_owner_changes_the_settings() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        receiver.setFeeBps(10);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        receiver.setTreasury(alice);
        vm.stopPrank();
    }

    function test_a_deposit_is_never_charged_more_than_the_fee_it_was_shown() public {
        // The depositor saw 0.25% and signed maxFeeBps = 25. The owner then raises the fee to 1% before the deposit is finished.
        bytes memory m = _deposit(alice, 1_000e6, 0, 25);
        vm.prank(owner);
        receiver.setFeeBps(100);
        receiver.finish(m, "");
        assertEq(usdc.balanceOf(treasury), 2_500_000, "charged the shown 0.25%, not the new 1%");
        // A deposit made after the raise, showing 1%, pays 1%.
        receiver.finish(_deposit(alice, 1_000e6, 0, 100), "");
        assertEq(usdc.balanceOf(treasury), 2_500_000 + 10_000_000);
    }

    function test_a_lowered_fee_applies_to_deposits_already_on_their_way() public {
        bytes memory m = _deposit(alice, 1_000e6, 0, 25);
        vm.prank(owner);
        receiver.setFeeBps(10);
        receiver.finish(m, "");
        assertEq(usdc.balanceOf(treasury), 1_000_000);
    }

    function test_treasury_can_be_moved_and_not_to_zero() public {
        vm.startPrank(owner);
        receiver.setTreasury(bob);
        vm.expectRevert(ArcBridgeReceiver.ZeroAddress.selector);
        receiver.setTreasury(address(0));
        vm.stopPrank();
        receiver.finish(_deposit(alice, 100e6, 0, 100), "");
        assertEq(usdc.balanceOf(bob), 250_000);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_ownership_moves_in_two_steps_and_cannot_be_renounced() public {
        vm.prank(owner);
        receiver.transferOwnership(bob);
        assertEq(receiver.owner(), owner, "not yet");
        vm.prank(bob);
        receiver.acceptOwnership();
        assertEq(receiver.owner(), bob);
        vm.prank(bob);
        vm.expectRevert();
        receiver.renounceOwnership();
    }

    // ---------------------------------------------------------------- what it refuses

    function test_refuses_a_message_not_addressed_to_it() public {
        bytes memory wrongCaller = _message(address(receiver), address(0), 10e6, 0, _hook(alice, 100));
        vm.expectRevert(ArcBridgeReceiver.NotForThisContract.selector);
        receiver.finish(wrongCaller, "");
        bytes memory wrongMint = _message(alice, address(receiver), 10e6, 0, _hook(alice, 100));
        vm.expectRevert(ArcBridgeReceiver.NotForThisContract.selector);
        receiver.finish(wrongMint, "");
    }

    function test_refuses_a_short_message_or_a_missing_hook() public {
        vm.expectRevert(ArcBridgeReceiver.BadMessage.selector);
        receiver.finish(hex"0001", "");
        bytes memory noHook = _message(address(receiver), address(receiver), 10e6, 0, "");
        vm.expectRevert(ArcBridgeReceiver.BadMessage.selector);
        receiver.finish(noHook, "");
    }

    function test_refuses_a_zero_or_self_recipient() public {
        vm.expectRevert(ArcBridgeReceiver.BadMessage.selector);
        receiver.finish(_deposit(address(0), 10e6, 0, 100), "");
        vm.expectRevert(ArcBridgeReceiver.BadMessage.selector);
        receiver.finish(_deposit(address(receiver), 10e6, 0, 100), "");
    }

    function test_a_deposit_cannot_be_finished_twice() public {
        bytes memory m = _deposit(alice, 10e6, 0, 100);
        receiver.finish(m, "");
        vm.expectRevert(bytes("nonce already used"));
        receiver.finish(m, "");
        assertEq(usdc.balanceOf(alice) + usdc.balanceOf(treasury), 10e6);
    }

    function test_if_circle_refuses_nothing_moves() public {
        transmitter.setRefuse(true);
        vm.expectRevert(ArcBridgeReceiver.TransmitterRefused.selector);
        receiver.finish(_deposit(alice, 10e6, 0, 100), "");
    }

    function test_a_burn_that_mints_nothing_is_refused() public {
        // Circle's fee equal to the whole amount leaves nothing to deliver.
        vm.expectRevert(ArcBridgeReceiver.NothingMinted.selector);
        receiver.finish(_deposit(alice, 10e6, 10e6, 100), "");
    }

    function test_cannot_be_built_with_a_bad_fee_or_zero_addresses() public {
        vm.expectRevert(ArcBridgeReceiver.FeeTooHigh.selector);
        new ArcBridgeReceiver(owner, IERC20(address(usdc)), transmitter, treasury, 101);
        vm.expectRevert(ArcBridgeReceiver.ZeroAddress.selector);
        new ArcBridgeReceiver(owner, IERC20(address(usdc)), transmitter, address(0), 10);
        vm.expectRevert(ArcBridgeReceiver.ZeroAddress.selector);
        new ArcBridgeReceiver(owner, IERC20(address(0)), transmitter, treasury, 10);
    }

    // ---------------------------------------------------------------- nothing stays stuck

    function test_a_burn_without_a_destination_caller_lands_here_and_the_owner_can_return_it() public {
        // A wrong burn: this contract as mint recipient, but anyone may finish it. Somebody does, directly on Circle's transmitter.
        bytes memory m = _message(address(receiver), address(0), 40e6, 0, _hook(alice, 100));
        transmitter.receiveMessage(m, "");
        assertEq(usdc.balanceOf(address(receiver)), 40e6);
        vm.expectRevert(ArcBridgeReceiver.NotForThisContract.selector);
        receiver.finish(m, "");

        vm.expectEmit(true, true, false, true);
        emit ArcBridgeReceiver.Rescued(address(usdc), alice, 40e6);
        vm.prank(owner);
        receiver.rescue(IERC20(address(usdc)), alice, 40e6);
        assertEq(usdc.balanceOf(alice), 40e6);
        assertEq(usdc.balanceOf(address(receiver)), 0);
    }

    function test_stray_tokens_are_never_paid_out_with_the_next_deposit() public {
        usdc.mint(address(receiver), 7e6);
        receiver.finish(_deposit(alice, 100e6, 0, 100), "");
        assertEq(usdc.balanceOf(alice) + usdc.balanceOf(treasury), 100e6, "only what this deposit minted");
        assertEq(usdc.balanceOf(address(receiver)), 7e6);
    }

    function test_only_the_owner_rescues_and_not_to_nowhere() public {
        usdc.mint(address(receiver), 5e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        receiver.rescue(IERC20(address(usdc)), alice, 5e6);
        vm.startPrank(owner);
        vm.expectRevert(ArcBridgeReceiver.ZeroAddress.selector);
        receiver.rescue(IERC20(address(usdc)), address(0), 5e6);
        vm.expectRevert(ArcBridgeReceiver.ZeroAddress.selector);
        receiver.rescue(IERC20(address(usdc)), address(receiver), 5e6);
        vm.stopPrank();
    }

    function test_rescue_cannot_run_in_the_middle_of_a_deposit() public {
        RescuingTransmitter evil = new RescuingTransmitter(usdc);
        ArcBridgeReceiver r = new ArcBridgeReceiver(address(evil), IERC20(address(usdc)), evil, treasury, FEE);
        bytes memory m = _message(address(r), address(r), 10e6, 0, _hook(alice, 100));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        r.finish(m, "");
    }

    function test_the_fee_cannot_be_sent_to_this_contract_and_renouncing_says_why() public {
        vm.startPrank(owner);
        vm.expectRevert(ArcBridgeReceiver.BadTreasury.selector);
        receiver.setTreasury(address(receiver));
        vm.expectRevert(ArcBridgeReceiver.RenounceDisabled.selector);
        receiver.renounceOwnership();
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- properties

    /// The recipient and the treasury always get exactly what was minted, nothing is left behind, and the charge never exceeds
    /// either the current fee or the fee the depositor was shown.
    function testFuzz_split_adds_up(uint96 amount, uint96 circleFee, uint16 current, uint16 shown) public {
        amount = uint96(bound(amount, 1, 1e15));
        circleFee = uint96(bound(circleFee, 0, amount - 1));
        current = uint16(bound(current, 0, 100));
        shown = uint16(bound(shown, 0, 65_535));
        vm.prank(owner);
        receiver.setFeeBps(current);
        bytes memory m = _deposit(alice, amount, circleFee, shown);
        receiver.finish(m, "");
        uint256 minted = uint256(amount) - circleFee;
        assertEq(usdc.balanceOf(alice) + usdc.balanceOf(treasury), minted);
        assertEq(usdc.balanceOf(address(receiver)), 0);
        uint256 cap = (minted * (current < shown ? current : shown)) / 10_000;
        assertEq(usdc.balanceOf(treasury), cap);
        assertLe(usdc.balanceOf(treasury), (minted * 100) / 10_000);
    }
}
