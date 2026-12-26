// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IMessageTransmitterV2 {
    function receiveMessage(bytes calldata message, bytes calldata attestation) external returns (bool success);
}

/// @title ArcBridgeReceiver
/// @notice The Arc end of a Tactora deposit made with Circle CCTP V2. The depositor burns USDC on the source chain with
///         `depositForBurnWithHook`, naming this contract as both the mint recipient and the only destination caller, and putting
///         `abi.encode(recipient, maxFeeBps)` in the hook data. Anyone (Tactora's relayer, or the depositor) then calls `finish` with
///         Circle's message and attestation: this contract has Circle mint the USDC to itself, takes the platform fee and sends
///         the rest to `recipient`, all in one transaction. Either the whole thing happens or nothing does.
///
///         The fee. `feeBps` is a setting of the owner and can be changed at any time without redeploying, up to the ceiling
///         `MAX_FEE_BPS` that is fixed in this code (1%). It is charged on what Circle actually minted (after Circle's own Fast
///         Transfer fee). A depositor is never charged more than the fee they were shown: the percentage that applied when they
///         deposited is in the hook data (`maxFeeBps`), and the charge is the smaller of that and the current setting, so raising the
///         fee later cannot reach a deposit that is already on its way. The fee is paid in USDC, to `treasury`.
///
///         What this contract never does: hold a depositor's funds between transactions (it ends every `finish` with the balance it
///         started with) or pick the recipient (that is in the depositor's own signed burn). Tokens that arrive any other way (a plain
///         transfer, or a burn that named this contract as mint recipient but not as destination caller) belong to nobody here, and
///         only the owner can send them out, with `rescue`.
contract ArcBridgeReceiver is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice The most the fee can ever be set to, in basis points (100 = 1%). Fixed in the code, not a setting.
    uint16 public constant MAX_FEE_BPS = 100;

    // CCTP V2 message layout: a 148-byte header, then the burn body (228 bytes), then the hook data.
    uint256 private constant DEST_CALLER_OFFSET = 108;
    uint256 private constant BODY_OFFSET = 148;
    uint256 private constant MINT_RECIPIENT_OFFSET = BODY_OFFSET + 36;
    uint256 private constant HOOK_OFFSET = BODY_OFFSET + 228;
    uint256 private constant HOOK_BYTES = 64; // abi.encode(address recipient, uint16 maxFeeBps): two words

    IERC20 public immutable usdc;
    IMessageTransmitterV2 public immutable transmitter;

    /// @notice Where the fee goes.
    address public treasury;
    /// @notice The platform fee now, in basis points. Applies to deposits that are finished from now on, up to what each one was shown.
    uint16 public feeBps;

    event Delivered(address indexed recipient, address indexed caller, uint256 minted, uint256 fee, uint256 net, uint16 feeBps);
    event FeeChanged(uint16 oldFeeBps, uint16 newFeeBps);
    event TreasuryChanged(address indexed oldTreasury, address indexed newTreasury);
    event Rescued(address indexed token, address indexed to, uint256 amount);

    error ZeroAddress();
    error FeeTooHigh();
    error BadMessage();
    error NotForThisContract();
    error NothingMinted();
    error TransmitterRefused();
    error BadTreasury();
    error RenounceDisabled();

    constructor(address owner_, IERC20 usdc_, IMessageTransmitterV2 transmitter_, address treasury_, uint16 feeBps_) Ownable(owner_) {
        if (address(usdc_) == address(0) || address(transmitter_) == address(0)) revert ZeroAddress();
        usdc = usdc_;
        transmitter = transmitter_;
        _setTreasury(treasury_);
        _setFee(feeBps_);
    }

    // ------------------------------------------------------------------ the deposit

    /// @notice Has Circle mint a deposit made for this contract, then pays the recipient it names, minus the platform fee.
    /// @dev Permissionless: the message and attestation decide everything, and the caller cannot change who is paid.
    function finish(bytes calldata message, bytes calldata attestation) external nonReentrant returns (address recipient, uint256 net) {
        if (message.length < HOOK_OFFSET + HOOK_BYTES) revert BadMessage();
        // The burn must have named this contract as the mint recipient and as the only caller allowed to finish it.
        if (bytes32(message[DEST_CALLER_OFFSET:DEST_CALLER_OFFSET + 32]) != _self32()) revert NotForThisContract();
        if (bytes32(message[MINT_RECIPIENT_OFFSET:MINT_RECIPIENT_OFFSET + 32]) != _self32()) revert NotForThisContract();
        (address to, uint16 maxFeeBps) = abi.decode(message[HOOK_OFFSET:HOOK_OFFSET + HOOK_BYTES], (address, uint16));
        if (to == address(0) || to == address(this)) revert BadMessage();

        uint256 before = usdc.balanceOf(address(this));
        // The balance difference is what the mint paid in. Both functions that move tokens (this and rescue) are nonReentrant.
        // slither-disable-next-line reentrancy-balance
        if (!transmitter.receiveMessage(message, attestation)) revert TransmitterRefused();
        uint256 minted = usdc.balanceOf(address(this)) - before;
        // A refusal guard: an exact zero means nothing arrived, so there is nothing to pay out.
        // slither-disable-next-line incorrect-equality
        if (minted == 0) revert NothingMinted();

        uint16 applied = feeBps < maxFeeBps ? feeBps : maxFeeBps;
        uint256 fee = (minted * applied) / 10_000;
        net = minted - fee;
        if (fee > 0) usdc.safeTransfer(treasury, fee);
        usdc.safeTransfer(to, net);
        emit Delivered(to, msg.sender, minted, fee, net, applied);
        return (to, net);
    }

    // ------------------------------------------------------------------ the owner's settings (no redeploy needed)

    /// @notice Sets the platform fee, 0 to `MAX_FEE_BPS`. Takes effect at once for deposits finished from now on.
    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        _setFee(newFeeBps);
    }

    /// @notice Sets where the fee is paid. Cannot be the zero address.
    function setTreasury(address newTreasury) external onlyOwner {
        _setTreasury(newTreasury);
    }

    /// @notice Sends out tokens that are sitting in this contract. Because `finish` pays out everything it mints in the same
    ///         transaction, anything here arrived outside it, and a deposit in flight can never be among it.
    /// @dev nonReentrant, so it cannot run in the middle of a `finish`.
    function rescue(IERC20 token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0) || to == address(this)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Rescued(address(token), to, amount);
    }

    /// @dev An owner who could rename ownership away would strand the settings, so renouncing is not offered.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ------------------------------------------------------------------ internals

    function _setFee(uint16 newFeeBps) private {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        emit FeeChanged(feeBps, newFeeBps);
        feeBps = newFeeBps;
    }

    function _setTreasury(address newTreasury) private {
        if (newTreasury == address(0)) revert ZeroAddress();
        // A fee paid to this contract would stay here.
        if (newTreasury == address(this)) revert BadTreasury();
        emit TreasuryChanged(treasury, newTreasury);
        treasury = newTreasury;
    }

    function _self32() private view returns (bytes32) {
        return bytes32(uint256(uint160(address(this))));
    }
}
