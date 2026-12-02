// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface IFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title TestMarketRouter
/// @notice TESTNET ONLY. Stands in for KyberSwap on a network that has no aggregator, for the browser market swaps. It prices
///         swaps at the test feed prices with no hidden spread and charges the PLATFORM FEE the way the real aggregator does on
///         mainnet: only in USDC (taken from the input when USDC is sold, from the output when USDC is bought, nothing when
///         neither side is USDC) and paid straight to the fee receiver inside the same transaction. So the fee wallet receives
///         the fee on testnet exactly as it will on mainnet. Outputs are paid from this contract's own balance (fund it with USDC
///         and test tokens). It is not an allowlisted swap target of the order contract. Never deploy to mainnet.
contract TestMarketRouter {
    using SafeERC20 for IERC20;

    /// @notice Largest platform fee the admin can set, in basis points (1%, the same ceiling as the real fee setting).
    uint16 public constant MAX_FEE_BPS = 100;

    address public immutable admin;
    /// @notice The quote token (USDC): the only token a fee is ever charged in.
    address public immutable quoteToken;
    address public feeReceiver;
    uint16 public feeBps;
    mapping(address => address) public feeds;

    error NotAdmin();
    error NoFeed(address token);
    error BadPrice(address token);
    error InsufficientLiquidity(address token, uint256 wanted, uint256 have);
    error ZeroAmount();
    error FeeTooHigh();
    error ReceiverNotSet();

    event FeedSet(address indexed token, address indexed feed);
    event FeeSet(address indexed receiver, uint16 feeBps);
    event Swapped(address indexed trader, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 platformFee);

    constructor(address admin_, address quoteToken_) {
        admin = admin_;
        quoteToken = quoteToken_;
    }

    function setFeed(address token, address feed) external {
        if (msg.sender != admin) revert NotAdmin();
        feeds[token] = feed;
        emit FeedSet(token, feed);
    }

    function setFee(address receiver, uint16 bps) external {
        if (msg.sender != admin) revert NotAdmin();
        if (bps > MAX_FEE_BPS) revert FeeTooHigh();
        if (bps != 0 && receiver == address(0)) revert ReceiverNotSet();
        feeReceiver = receiver;
        feeBps = bps;
        emit FeeSet(receiver, bps);
    }

    /// @notice What the trader receives and the platform fee (in USDC) for `amountIn` of `tokenIn`.
    function quoteWithFee(address tokenIn, address tokenOut, uint256 amountIn) public view returns (uint256 out, uint256 fee) {
        if (tokenIn == quoteToken) {
            fee = Math.mulDiv(amountIn, feeBps, 10_000);
            out = _convert(tokenIn, tokenOut, amountIn - fee);
        } else if (tokenOut == quoteToken) {
            uint256 gross = _convert(tokenIn, tokenOut, amountIn);
            fee = Math.mulDiv(gross, feeBps, 10_000);
            out = gross - fee;
        } else {
            out = _convert(tokenIn, tokenOut, amountIn);
        }
    }

    /// @notice Output for `amountIn` after the platform fee (same name and shape as the plain test router).
    function quote(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256 out) {
        (out,) = quoteWithFee(tokenIn, tokenOut, amountIn);
    }

    /// @notice Sells exactly `amountIn` of `tokenIn` from the caller for `tokenOut`, paid to the caller.
    function swapExactIn(address tokenIn, address tokenOut, uint256 amountIn) external returns (uint256 out) {
        if (amountIn == 0) revert ZeroAmount();
        uint256 fee;
        (out, fee) = quoteWithFee(tokenIn, tokenOut, amountIn);
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        // The fee leaves in the same transaction: from the input when USDC is sold, from the router's USDC when USDC is bought.
        if (fee != 0) IERC20(quoteToken).safeTransfer(feeReceiver, fee);
        uint256 have = IERC20(tokenOut).balanceOf(address(this));
        if (have < out) revert InsufficientLiquidity(tokenOut, out, have);
        IERC20(tokenOut).safeTransfer(msg.sender, out);
        emit Swapped(msg.sender, tokenIn, tokenOut, amountIn, out, fee);
    }

    function _convert(address tokenIn, address tokenOut, uint256 amountIn) private view returns (uint256) {
        uint256 pIn = _usd18(tokenIn);
        uint256 pOut = _usd18(tokenOut);
        uint256 dIn = IERC20Metadata(tokenIn).decimals();
        uint256 dOut = IERC20Metadata(tokenOut).decimals();
        return Math.mulDiv(amountIn, pIn * 10 ** dOut, pOut * 10 ** dIn);
    }

    function _usd18(address token) private view returns (uint256) {
        address feed = feeds[token];
        if (feed == address(0)) revert NoFeed(token);
        (, int256 answer,,,) = IFeed(feed).latestRoundData();
        if (answer <= 0) revert BadPrice(token);
        return uint256(answer) * 10 ** (18 - IFeed(feed).decimals());
    }
}
