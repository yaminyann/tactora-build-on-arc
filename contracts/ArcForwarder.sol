// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";

/// @title ArcForwarder
/// @notice Lets a trader's signature, instead of the trader's transaction, create, cancel or manage an order or DCA plan. Anyone may
///         submit the signed request and pay its gas (Tactora's relayer does, so the trader needs no gas); the trader's funds can
///         only move as the trader signed. It is the one forwarder an ArcTradeOrders contract trusts (set once, in that contract's
///         constructor), and ArcTradeOrders reads the real user from the 20 bytes this contract appends to the call.
///
///         What a signature authorises: one call to `to` with exactly `data`, before `deadline`, once (`nonce`). It cannot be replayed
///         on another chain or another forwarder (EIP-712 domain), and a bad request reverts as a whole, so no nonce is spent.
///         Smart-contract wallets sign through ERC-1271.
///
///         An optional ERC-2612 permit rides along, so the trader approves and acts with two signatures and no transaction at all.
///         A permit that cannot run (already used, or the token has none) is skipped: the call below then works or reverts on the
///         allowance the trader already gave.
///
///         Only six ArcTradeOrders calls are forwardable. The rest (keeper and owner functions) never read the appended address, and
///         forwarding them would only make this contract the caller, so they are refused here.
contract ArcForwarder is EIP712 {
    struct Request {
        address from;
        address to;
        uint256 nonce;
        uint256 deadline;
        bytes data;
    }

    struct PermitData {
        address token; // address(0): no permit
        uint256 value;
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    bytes32 public constant REQUEST_TYPEHASH = keccak256("ForwardRequest(address from,address to,uint256 nonce,uint256 deadline,bytes data)");


    bytes4 private constant CREATE_ORDER = bytes4(keccak256("createOrder((address,uint8,uint8,uint256,uint256,uint256,uint16,uint16,uint40))"));

    bytes4 private constant CREATE_DCA = bytes4(keccak256("createDca(address,uint256,uint16,uint32,uint40,uint16,uint256)"));
    bytes4 private constant CANCEL_ORDER = bytes4(keccak256("cancelOrder(uint256)"));
    bytes4 private constant CANCEL_DCA = bytes4(keccak256("cancelDca(uint256)"));
    bytes4 private constant PAUSE_DCA = bytes4(keccak256("pauseDca(uint256)"));
    bytes4 private constant RESUME_DCA = bytes4(keccak256("resumeDca(uint256)"));

    /// @notice nonceUsed[user][nonce]. Nonces are chosen freely (a random 256-bit number is fine), so several signed requests,
    ///         for example the rungs of a ladder, can be submitted in any order.
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    event Forwarded(address indexed from, address indexed to, bytes4 indexed selector);
    event NonceInvalidated(address indexed from, uint256 nonce);

    error RequestExpired();
    error NonceUsed();
    error BadSignature();
    error NotForwardable(bytes4 selector);
    error EmptyData();

    constructor() EIP712("ArcForwarder", "1") {}

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice The digest the user signs (EIP-712) for `req`.
    function hashRequest(Request calldata req) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(REQUEST_TYPEHASH, req.from, req.to, req.nonce, req.deadline, keccak256(req.data))));
    }

    function isForwardable(bytes4 selector) public pure returns (bool) {
        return selector == CREATE_ORDER || selector == CREATE_DCA || selector == CANCEL_ORDER || selector == CANCEL_DCA || selector == PAUSE_DCA || selector == RESUME_DCA;
    }

    /// @notice Withdraws a signature the caller handed out but no longer wants used: that nonce can never be spent afterwards.
    ///         A transaction from the signer, so it does not depend on the relayer or on anyone else.
    function invalidateNonce(uint256 nonce) external {
        if (nonceUsed[msg.sender][nonce]) revert NonceUsed();
        nonceUsed[msg.sender][nonce] = true;
        emit NonceInvalidated(msg.sender, nonce);
    }

    /// @notice Runs the signed request. The caller (anyone) pays the gas.
    function execute(Request calldata req, bytes calldata signature, PermitData calldata permit) external returns (bytes memory result) {
        if (block.timestamp > req.deadline) revert RequestExpired();
        if (req.data.length < 4) revert EmptyData();
        bytes4 selector = bytes4(req.data[:4]);
        if (!isForwardable(selector)) revert NotForwardable(selector);
        if (nonceUsed[req.from][req.nonce]) revert NonceUsed();
        if (!SignatureChecker.isValidSignatureNow(req.from, hashRequest(req), signature)) revert BadSignature();
        nonceUsed[req.from][req.nonce] = true;

        // The permit is its own signature, checked by the token. Whoever first presents it spends it, so a failure here is not an
        // error: the allowance it would have granted may already be there.
        if (permit.token != address(0)) {
            try IERC20Permit(permit.token).permit(req.from, req.to, permit.value, permit.deadline, permit.v, permit.r, permit.s) {} catch {}
        }

        bool ok;
        (ok, result) = req.to.call(abi.encodePacked(req.data, req.from));
        if (!ok) {
            if (result.length == 0) revert();
            assembly ("memory-safe") { revert(add(result, 32), mload(result)) }
        }
        emit Forwarded(req.from, req.to, selector);
    }
}
