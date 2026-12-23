// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice Minimal Chainlink-compatible feed surface.
interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (
        uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
    );
}

/// @dev Namespacing permits the OrderExpired error and lifecycle event to share a name.
interface IArcTradeErrors {
    error OrderExpired(uint256 id);
}

/// @title ArcTradeOrders
/// @notice Escrow-backed conditional orders and recurring quote-token purchases.
/// @dev Quote, base tokens, feeds, and swap targets must be trusted, standard ERC-20/feed contracts.
///      Arbitrary keeper calldata is constrained by exact input spend and net output balance checks.
///      There is no native-token handling, standing allowance, rescue, or owner withdrawal.
///      Users can always cancel orders or cancel DCA plans and withdraw escrow during the config delay window.
///      Production deployments should use a configuration delay of 48 hours or more.
///      v2 additions (unaudited): owner-set minimum order size, queued configuration that expires, rich
///      ConfigQueued events, oracle round completeness check, paged views, batch order execution, no renounce.
///      v3 additions (unaudited): every operating parameter is state the owner can change without a redeploy,
///      within hard ceilings and without ever touching escrow: configuration delay (raise now, lower through the
///      queue), protocol fee and treasury, keeper fee (lower now, raise through the queue), slippage ceiling and
///      DCA limits, an optional keeper allowlist, and the swap-target allowlist (add through the queue, remove now).
///      Fees apply to the output of an execution; raising any fee waits out the configuration delay so users can
///      cancel first. Built with via-IR: check `forge build --sizes` before adding code.
contract ArcTradeOrders is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant BPS = 10_000;
    uint256 private constant WAD = 1e18;
    uint256 private constant MAX_USER_PRICE = type(uint128).max;
    /// @dev A queued configuration change can only be applied inside [eta, eta + CONFIG_GRACE].
    uint256 private constant CONFIG_GRACE = 14 days;
    /// @notice Hard ceilings that no owner action can exceed.
    uint16 public constant MAX_PLATFORM_FEE_BPS = 300;
    uint16 public constant MAX_KEEPER_FEE_BPS = 100;
    /// @notice Ceiling of the flat keeper fee, in quote-token smallest units (1 USDC with 6 decimals).
    uint256 public constant MAX_KEEPER_FLAT_FEE = 1_000_000;
    /// @notice The flat keeper fee never takes more than this share of one swap (1/10), so a dust order cannot be eaten by it.
    uint256 private constant FLAT_FEE_SHARE_DIVISOR = 10;
    uint16 public constant MAX_SLIPPAGE_CEILING_BPS = 5000;

    enum Side { BUY, SELL }
    enum OrderType { LIMIT, STOP_LOSS, TAKE_PROFIT, STOP_LIMIT, TRAILING_STOP, OCO }
    enum Status { OPEN, EXECUTED, CANCELLED, EXPIRED }
    enum DcaStatus { ACTIVE, PAUSED, CANCELLED, COMPLETED }

    struct TokenConfig {
        address feed;
        uint8 feedDecimals;
        uint8 tokenDecimals;
        uint32 maxStaleness;
    }

    struct PendingConfig {
        address subject;
        address feed;
        uint32 maxStaleness;
        bool isToken;
        bool allowed;
        uint256 eta;
        uint8 kind;
        uint256 value;
    }

    /// @dev Kinds of queued parameter change (kind 0 is a token or swap-target change).
    uint8 public constant KIND_DELAY = 1;
    uint8 public constant KIND_PLATFORM_FEE = 2;
    uint8 public constant KIND_KEEPER_FEE = 3;
    uint8 public constant KIND_KEEPER_FLAT_FEE = 4;

    /// @notice Every operating parameter in one read, for admin screens and keepers.
    struct ProtocolConfig {
        uint32 configDelay;
        uint16 keeperFeeBps;
        uint16 platformFeeBps;
        address treasury;
        uint256 minOrderQuote;
        uint16 maxSlippageBps;
        uint32 minDcaInterval;
        uint16 maxDcaBuys;
        bool keeperAllowlistEnabled;
        bool paused;
        uint256 keeperFlatFee;
    }

    struct CreateParams {
        address base;
        Side side;
        OrderType orderType;
        uint256 amountIn;
        uint256 triggerPrice;
        uint256 limitPrice;
        uint16 trailBps;
        uint16 maxSlippageBps;
        uint40 expiry;
    }

    struct Order {
        address owner;
        Side side;
        OrderType orderType;
        Status status;
        uint40 expiry;
        bool stopActivated;
        address base;
        uint16 trailBps;
        uint16 maxSlippageBps;
        uint40 createdAt;
        uint40 executedAt;
        uint256 amountIn;
        uint256 triggerPrice;
        uint256 limitPrice;
        uint256 peakPrice;
        uint256 amountOut;
        uint256 executionPrice;
    }

    struct Dca {
        address owner;
        DcaStatus status;
        uint40 nextExecution;
        uint32 interval;
        address base;
        uint16 maxSlippageBps;
        uint16 executions;
        uint40 createdAt;
        uint256 amountPerBuy;
        uint256 budgetRemaining;
        uint256 maxPrice;
        uint256 totalSpent;
        uint256 totalBought;
    }

    address public immutable quote;
    /// @notice Delay before a queued change can be applied. Raised at once, lowered only through the queue.
    uint32 public configDelay;
    uint256 private _configNonce;
    mapping(bytes32 => PendingConfig) private _pendingConfigs;
    /// @notice Keeper fee on swap output in basis points. Starts at 0.10% and can only ever be lowered.
    uint16 public keeperFeeBps = 10;
    /// @notice Protocol fee in basis points, paid to the treasury always in the quote token (USDC): from the output of a sell, from the spend of a buy or DCA purchase. Zero until the owner raises it (queued).
    uint16 public platformFeeBps;
    /// @notice Flat keeper fee per execution in quote-token (USDC) units, always paid in the quote token: from the output of a
    ///         sell, from the spend of a buy or DCA purchase. Capped at 1/10 of the swap. Starts at 0; raising it is queued.
    uint256 public keeperFlatFee;
    /// @notice Receives the protocol fee. Starts as the owner.
    address public treasury;
    /// @notice Largest slippage a user may set on an order or plan.
    uint16 public maxSlippageBps = 1000;
    /// @notice Shortest allowed gap between DCA buys, in seconds.
    uint32 public minDcaInterval = 3600;
    /// @notice Most buys one DCA plan may hold.
    uint16 public maxDcaBuys = 520;
    /// @notice When true only authorizedKeepers may call the execute functions. Refunds and cancels never depend on it.
    bool public keeperAllowlistEnabled;
    mapping(address => bool) public authorizedKeepers;
    /// @notice Minimum order size in quote-token smallest units (0 disables). Keeps dust orders out so keepers are paid for their gas.
    uint256 public minOrderQuote;
    uint256 public nextOrderId = 1;
    uint256 public nextDcaId = 1;
    mapping(address => TokenConfig) public tokenConfigs;
    mapping(address => bool) public swapTargets;
    /// @notice Most of one token the contract takes into escrow, in the token's smallest units (0: no limit). A launch circuit
    ///         breaker: it only refuses new deposits, and never touches, blocks or delays what is already escrowed.
    mapping(address => uint256) public escrowCap;
    mapping(uint256 => Order) private _orders;
    mapping(address => uint256[]) private _orderIds;
    mapping(uint256 => Dca) private _dcas;
    mapping(address => uint256[]) private _dcaIds;

    error ZeroAddress();
    error InvalidParameters();
    error UnsupportedDecimals();
    error TokenNotSupported(address token);
    error StalePrice(address token);
    error InvalidPrice(address token);
    error InvalidOrder(uint256 id);
    error OrderNotOpen(uint256 id);
    error NotOrderOwner();
    error NotTriggered();
    error NotExpired();
    error SwapTargetNotAllowed(address target);
    error SwapFailed();
    error PartialFill(uint256 spent, uint256 required);
    error InvalidBalanceDelta();
    error TransferAmountMismatch();
    error InsufficientOutput(uint256 net, uint256 minOut);
    error InvalidDca(uint256 id);
    error DcaNotActive();
    error DcaNotPaused();
    error DcaNotCancellable();
    error NotDcaOwner();
    error DcaNotDue();
    error PriceAboveCap(uint256 price, uint256 cap);
    error TimestampOverflow();
    error InvalidDelay();
    error ConfigNotReady();
    error ConfigUnknown();
    error ConfigExpired();
    error OrderTooSmall(uint256 value, uint256 minimum);
    error RenounceDisabled();
    error NotSelf();
    error BatchLengthMismatch();
    error KeeperNotAuthorized();
    error FeeTooHigh();
    error TreasuryNotSet();
    error EscrowCapExceeded(address token, uint256 cap);

    /// @notice The forwarder whose calls carry the real user in the last 20 bytes of the calldata. Only the six user functions read it.
    address public immutable trustedForwarder;

    event TokenConfigured(address indexed token, address indexed feed, uint8 feedDecimals, uint8 tokenDecimals, uint32 maxStaleness);
    event SwapTargetSet(address indexed target, bool allowed);
    event ConfigQueued(bytes32 indexed changeId, uint256 eta, address subject, address feed, uint32 maxStaleness, bool isToken, bool allowed);
    event MinOrderQuoteSet(uint256 minimum);
    event BatchItemFailed(uint256 indexed id);
    event ConfigCancelled(bytes32 indexed changeId);
    event StopActivated(uint256 indexed id, uint256 price);
    event KeeperFeeSet(uint16 feeBps);
    event ParamQueued(bytes32 indexed changeId, uint256 eta, uint8 kind, uint256 value);
    event ConfigDelaySet(uint32 delay);
    event PlatformFeeSet(uint16 feeBps);
    event TreasurySet(address indexed treasury);
    event LimitsSet(uint16 maxSlippageBps, uint32 minDcaInterval, uint16 maxDcaBuys);
    event KeeperSet(address indexed keeper, bool authorized);
    event KeeperAllowlistSet(bool enabled);
    event EscrowCapSet(address indexed token, uint256 cap);
    event PlatformFeePaid(address indexed token, address indexed treasury, uint256 amount);
    event KeeperFlatFeeSet(uint256 fee);
    event KeeperFlatFeePaid(address indexed keeper, uint256 amount);
    event OrderCreated(uint256 indexed id, address indexed owner, address indexed base, CreateParams params, uint256 peakPrice, uint40 createdAt);
    event OrderExecuted(uint256 indexed id, address indexed owner, address indexed keeper, uint256 amountIn, uint256 net, uint256 keeperFee, uint256 executionPrice);
    event OrderCancelled(uint256 indexed id, address indexed owner, uint256 refund);
    event OrderExpired(uint256 indexed id, address indexed owner, uint256 refund);
    event TrailingPeakUpdated(uint256 indexed id, uint256 peakPrice);
    event DcaCreated(uint256 indexed id, address indexed owner, Dca plan);
    event DcaPaused(uint256 indexed id);
    event DcaResumed(uint256 indexed id, uint40 nextExecution);
    event DcaCancelled(uint256 indexed id, address indexed owner, uint256 refund);
    event DcaExecuted(uint256 indexed id, address indexed owner, address indexed keeper, uint256 amountIn, uint256 net, uint256 keeperFee, uint40 nextExecution);
    event DcaCompleted(uint256 indexed id);

    /// @notice Sets the administrator and the ERC-20 quote token; neither is hardcoded.
    /// @param forwarder_ The one contract allowed to act for a user who signed a request (see ArcForwarder), or address(0) for none.
    ///        It is fixed for the life of this contract, so a changed owner key can never point it somewhere else.
    constructor(address owner_, address quote_, uint32 configDelay_, address forwarder_) Ownable(owner_) {
        if (quote_ == address(0)) revert ZeroAddress();
        trustedForwarder = forwarder_;
        if (configDelay_ < 1 hours || configDelay_ > 14 days) revert InvalidDelay();
        quote = quote_;
        configDelay = configDelay_;
        treasury = owner_;
    }

    /// @notice Queues a token feed change; decimal metadata is read only when applied.
    function queueTokenConfig(address token, address feed, uint32 maxStaleness) external onlyOwner nonReentrant returns (bytes32 changeId) {
        if (token == address(0)) revert ZeroAddress();
        if (maxStaleness < 60 || maxStaleness > 172800) revert InvalidParameters();
        changeId = _queueConfig(PendingConfig(token, feed, maxStaleness, true, false, block.timestamp + configDelay, 0, 0));
    }

    /// @notice Queues a swap target change; target validity is checked again when applied.
    function queueSwapTarget(address target, bool allowed) external onlyOwner nonReentrant returns (bytes32 changeId) {
        if (target == address(0)) revert ZeroAddress();
        if (allowed && (target == address(this) || target.code.length == 0)) revert InvalidParameters();
        changeId = _queueConfig(PendingConfig(target, address(0), 0, false, allowed, block.timestamp + configDelay, 0, 0));
    }

    /// @notice Applies a queued change only after its full configuration delay.
    function applyConfig(bytes32 changeId) external onlyOwner nonReentrant {
        PendingConfig memory pending = _pendingConfigs[changeId];
        if (pending.eta == 0) revert ConfigUnknown();
        if (block.timestamp < pending.eta) revert ConfigNotReady();
        if (block.timestamp > pending.eta + CONFIG_GRACE) revert ConfigExpired();
        delete _pendingConfigs[changeId];
        if (pending.kind == KIND_DELAY) _setDelay(uint32(pending.value));
        else if (pending.kind == KIND_PLATFORM_FEE) _setPlatformFee(uint16(pending.value));
        else if (pending.kind == KIND_KEEPER_FEE) _setKeeperFee(uint16(pending.value));
        else if (pending.kind == KIND_KEEPER_FLAT_FEE) _setKeeperFlatFee(pending.value);
        else if (pending.isToken) _setToken(pending.subject, pending.feed, pending.maxStaleness);
        else _setSwapTarget(pending.subject, pending.allowed);
    }

    /// @notice Queues a parameter change that needs the delay: lowering the delay, raising the protocol fee,
    ///         or raising the keeper fee. Lowering a fee or raising the delay needs no queue (see the setters).
    function queueParam(uint8 kind, uint256 value) external onlyOwner nonReentrant returns (bytes32 changeId) {
        if (kind == KIND_DELAY) {
            if (value < 1 hours || value >= configDelay) revert InvalidDelay();
        } else if (kind == KIND_PLATFORM_FEE) {
            if (value > MAX_PLATFORM_FEE_BPS) revert FeeTooHigh();
            if (value <= platformFeeBps) revert InvalidParameters();
            if (treasury == address(0)) revert TreasuryNotSet();
        } else if (kind == KIND_KEEPER_FEE) {
            if (value > MAX_KEEPER_FEE_BPS) revert FeeTooHigh();
            if (value <= keeperFeeBps) revert InvalidParameters();
        } else if (kind == KIND_KEEPER_FLAT_FEE) {
            if (value > MAX_KEEPER_FLAT_FEE) revert FeeTooHigh();
            if (value <= keeperFlatFee) revert InvalidParameters();
        } else {
            revert InvalidParameters();
        }
        uint256 eta = block.timestamp + configDelay;
        changeId = keccak256(abi.encode(address(this), ++_configNonce, kind, value));
        _pendingConfigs[changeId] = PendingConfig(address(0), address(0), 0, false, false, eta, kind, value);
        emit ParamQueued(changeId, eta, kind, value);
    }

    /// @notice Raises the configuration delay at once (a longer delay only protects users more). Lowering it
    ///         goes through queueParam so a stolen key cannot shorten the window and then use it.
    function setConfigDelay(uint32 newDelay) external onlyOwner nonReentrant {
        if (newDelay < configDelay) revert InvalidDelay();
        _setDelay(newDelay);
    }

    /// @notice Lowers (or keeps) the protocol fee at once. Raising it goes through queueParam.
    function setPlatformFeeBps(uint16 feeBps) external onlyOwner nonReentrant {
        if (feeBps > platformFeeBps) revert InvalidParameters();
        _setPlatformFee(feeBps);
    }

    /// @notice Sets where the protocol fee goes. It never touches escrow, so it needs no delay.
    function setTreasury(address newTreasury) external onlyOwner nonReentrant {
        if (newTreasury == address(0)) revert ZeroAddress();
        // Fees paid to this contract would never leave it.
        if (newTreasury == address(this)) revert InvalidParameters();
        treasury = newTreasury;
        emit TreasurySet(newTreasury);
    }

    /// @notice Sets the slippage ceiling and the DCA limits. They only shape orders and plans created afterwards.
    function setLimits(uint16 maxSlippage, uint32 minInterval, uint16 maxBuys) external onlyOwner nonReentrant {
        if (maxSlippage < 10 || maxSlippage > MAX_SLIPPAGE_CEILING_BPS) revert InvalidParameters();
        if (minInterval < 300 || minInterval > 7 days || maxBuys == 0 || maxBuys > 1000) revert InvalidParameters();
        maxSlippageBps = maxSlippage;
        minDcaInterval = minInterval;
        maxDcaBuys = maxBuys;
        emit LimitsSet(maxSlippage, minInterval, maxBuys);
    }

    /// @notice Adds or removes a keeper from the allowlist. The list only matters while the allowlist is enabled.
    function setKeeper(address keeper, bool authorized) external onlyOwner nonReentrant {
        if (keeper == address(0)) revert ZeroAddress();
        authorizedKeepers[keeper] = authorized;
        emit KeeperSet(keeper, authorized);
    }

    /// @notice Restricts execution to the allowlist, or opens it to anyone again. Users can always cancel and refund.
    function setKeeperAllowlistEnabled(bool enabled) external onlyOwner nonReentrant {
        keeperAllowlistEnabled = enabled;
        emit KeeperAllowlistSet(enabled);
    }

    /// @notice All operating parameters in one call.
    function protocolConfig() external view returns (ProtocolConfig memory c) {
        c = ProtocolConfig(configDelay, keeperFeeBps, platformFeeBps, treasury, minOrderQuote, maxSlippageBps, minDcaInterval, maxDcaBuys, keeperAllowlistEnabled, paused(), keeperFlatFee);
    }

    function _setDelay(uint32 newDelay) private {
        if (newDelay < 1 hours || newDelay > 14 days) revert InvalidDelay();
        configDelay = newDelay;
        emit ConfigDelaySet(newDelay);
    }

    function _setPlatformFee(uint16 feeBps) private {
        if (feeBps > MAX_PLATFORM_FEE_BPS) revert FeeTooHigh();
        if (feeBps != 0 && treasury == address(0)) revert TreasuryNotSet();
        platformFeeBps = feeBps;
        emit PlatformFeeSet(feeBps);
    }

    function _setKeeperFlatFee(uint256 fee) private {
        if (fee > MAX_KEEPER_FLAT_FEE) revert FeeTooHigh();
        keeperFlatFee = fee;
        emit KeeperFlatFeeSet(fee);
    }

    function _setKeeperFee(uint16 feeBps) private {
        if (feeBps > MAX_KEEPER_FEE_BPS) revert FeeTooHigh();
        keeperFeeBps = feeBps;
        emit KeeperFeeSet(feeBps);
    }

    /// @notice Cancels a pending configuration change without applying it.
    function cancelConfig(bytes32 changeId) external onlyOwner nonReentrant {
        if (_pendingConfigs[changeId].eta == 0) revert ConfigUnknown();
        delete _pendingConfigs[changeId];
        emit ConfigCancelled(changeId);
    }

    /// @notice Returns the earliest apply timestamp, or zero for an unknown or consumed change.
    function pendingConfigEta(bytes32 changeId) external view returns (uint256) {
        return _pendingConfigs[changeId].eta;
    }

    /// @notice Immediately disables a token without blocking refunds or altering decimal metadata.
    function disableToken(address token) external onlyOwner nonReentrant {
        if (token == address(0)) revert ZeroAddress();
        TokenConfig storage config = tokenConfigs[token];
        config.feed = address(0);
        emit TokenConfigured(token, address(0), config.feedDecimals, config.tokenDecimals, config.maxStaleness);
    }

    /// @notice Immediately revokes a swap target's permission.
    function disableSwapTarget(address target) external onlyOwner nonReentrant {
        _setSwapTarget(target, false);
    }

    function _queueConfig(PendingConfig memory pending) private returns (bytes32 changeId) {
        changeId = keccak256(abi.encode(address(this), ++_configNonce, pending));
        _pendingConfigs[changeId] = pending;
        emit ConfigQueued(changeId, pending.eta, pending.subject, pending.feed, pending.maxStaleness, pending.isToken, pending.allowed);
    }

    /// @notice Registers a feed, or disables new usage with a zero feed without blocking refunds.
    /// @dev Decimal bounds keep powers of ten representable; existing metadata is kept on disable.
    function _setToken(address token, address feed, uint32 maxStaleness) private {
        if (token == address(0)) revert ZeroAddress();
        if (maxStaleness < 60 || maxStaleness > 172800) revert InvalidParameters();
        if (feed == address(0)) {
            TokenConfig storage config = tokenConfigs[token];
            config.feed = address(0);
            config.maxStaleness = maxStaleness;
            emit TokenConfigured(token, feed, config.feedDecimals, config.tokenDecimals, maxStaleness);
            return;
        }
        uint8 td = IERC20Metadata(token).decimals();
        uint8 fd = AggregatorV3Interface(feed).decimals();
        if (td > 59 || fd > 77) revert UnsupportedDecimals();
        tokenConfigs[token] = TokenConfig(feed, fd, td, maxStaleness);
        emit TokenConfigured(token, feed, fd, td, maxStaleness);
    }

    /// @notice Allows or revokes an external swap contract. Targets receive only exact input approval.
    function _setSwapTarget(address target, bool allowed) private {
        if (target == address(0)) revert ZeroAddress();
        if (allowed && (target == address(this) || target.code.length == 0)) revert InvalidParameters();
        swapTargets[target] = allowed;
        emit SwapTargetSet(target, allowed);
    }

    /// @notice Lowers the output-denominated keeper fee at once. Raising it (up to MAX_KEEPER_FEE_BPS) goes through queueParam.
    function setKeeperFeeBps(uint16 feeBps) external onlyOwner nonReentrant {
        if (feeBps > keeperFeeBps) revert InvalidParameters();
        _setKeeperFee(feeBps);
    }

    /// @notice Lowers the flat keeper fee at once. Raising it (up to MAX_KEEPER_FLAT_FEE) goes through queueParam.
    function setKeeperFlatFee(uint256 fee) external onlyOwner nonReentrant {
        if (fee > keeperFlatFee) revert InvalidParameters();
        _setKeeperFlatFee(fee);
    }

    /// @notice Sets the minimum order size in quote-token units. It only affects orders created afterwards,
    ///         so it can be changed instantly: it can block new orders (like pause) but never touches escrow.
    function setMinOrderQuote(uint256 minimum) external onlyOwner nonReentrant {
        if (minimum > 10_000 * (10 ** uint256(IERC20Metadata(quote).decimals()))) revert InvalidParameters();
        minOrderQuote = minimum;
        emit MinOrderQuoteSet(minimum);
    }

    /// @notice Sets or lifts the escrow cap of one token. Instant in both directions: it can only refuse new deposits.
    function setEscrowCap(address token, uint256 cap) external onlyOwner nonReentrant {
        escrowCap[token] = cap;
        emit EscrowCapSet(token, cap);
    }

    /// @dev Renouncing would freeze configuration for good and, while paused, disable execution forever.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice Stops new escrow and executions; refunds and plan management remain available.
    function pause() external onlyOwner nonReentrant { _pause(); }

    /// @notice Restores new escrow and executions.
    function unpause() external onlyOwner nonReentrant { _unpause(); }

    /// @notice Returns the token's validated USD price scaled to 18 decimals.
    function usdPrice18(address token) external view returns (uint256) {
        (uint256 price,) = _usdPrice18(token);
        return price;
    }

    /// @notice Returns quote-per-whole-base scaled to 1e18 and the older feed timestamp.
    function currentPrice(address base) public view returns (uint256 price18, uint256 updatedAt) {
        (uint256 baseUsd, uint256 baseTime) = _usdPrice18(base);
        (uint256 quoteUsd, uint256 quoteTime) = _usdPrice18(quote);
        price18 = Math.mulDiv(baseUsd, WAD, quoteUsd);
        if (price18 == 0) revert InvalidPrice(base);
        updatedAt = Math.min(baseTime, quoteTime);
    }

    /// @notice Converts base smallest units to quote smallest units, rounding down.
    function quoteForBase(address base, uint256 baseAmount, uint256 price18) public view returns (uint256) {
        uint8 bd = tokenConfigs[base].tokenDecimals;
        uint8 qd = tokenConfigs[quote].tokenDecimals;
        if (qd <= bd) return Math.mulDiv(baseAmount, price18, WAD * _pow10(bd - qd));
        // Decomposition retains the fractional part without an overflowing price * scale product.
        uint256 scale = _pow10(qd - bd);
        uint256 whole = Math.mulDiv(baseAmount, price18, WAD);
        return Math.mulDiv(whole, scale, 1) + Math.mulDiv(mulmod(baseAmount, price18, WAD), scale, WAD);
    }

    /// @notice Converts quote smallest units to base smallest units, rounding down.
    function baseForQuote(address base, uint256 quoteAmount, uint256 price18) public view returns (uint256) {
        if (price18 == 0) revert InvalidPrice(base);
        uint8 bd = tokenConfigs[base].tokenDecimals;
        uint8 qd = tokenConfigs[quote].tokenDecimals;
        if (bd >= qd) return Math.mulDiv(quoteAmount, WAD * _pow10(bd - qd), price18);
        return Math.mulDiv(Math.mulDiv(quoteAmount, WAD, price18), 1, _pow10(qd - bd));
    }

    /// @notice Escrows a new order after validating its pair, trigger, and slippage settings.
    function createOrder(CreateParams calldata p) external nonReentrant whenNotPaused returns (uint256 id) {
        if (p.base == quote || p.amountIn == 0 || p.expiry <= block.timestamp) revert InvalidParameters();
        _validateSlippage(p.maxSlippageBps);
        if (p.orderType != OrderType.LIMIT && p.side != Side.SELL) revert InvalidParameters();
        (uint256 price,) = currentPrice(p.base);
        _validateOrderPrices(p, price);
        _checkMinimum(p.side == Side.BUY ? p.amountIn : quoteForBase(p.base, p.amountIn, price));
        id = nextOrderId++;
        Order storage o = _orders[id];
        o.owner = _user();
        o.base = p.base;
        o.side = p.side;
        o.orderType = p.orderType;
        o.status = Status.OPEN;
        o.amountIn = p.amountIn;
        o.triggerPrice = p.triggerPrice;
        o.limitPrice = p.limitPrice;
        o.peakPrice = p.orderType == OrderType.TRAILING_STOP ? price : 0;
        o.trailBps = p.trailBps;
        o.maxSlippageBps = p.maxSlippageBps;
        o.expiry = p.expiry;
        o.createdAt = _time(block.timestamp);
        _orderIds[_user()].push(id);
        _pull(p.side == Side.BUY ? quote : p.base, p.amountIn);
        emit OrderCreated(id, _user(), p.base, p, o.peakPrice, o.createdAt);
    }

    /// @notice Executes an open triggered order using keeper-provided calldata and net output checks.
    function execute(uint256 id, address target, bytes calldata data) external nonReentrant whenNotPaused {
        _checkKeeper();
        _execute(id, target, data, msg.sender);
    }

    /// @notice Executes many orders in one transaction. An item that cannot execute is skipped (and logged),
    ///         not reverted, so one stuck order never blocks the batch. The caller earns each fee.
    /// @return executed How many items were executed.
    function executeMany(uint256[] calldata ids, address[] calldata targets, bytes[] calldata datas)
        external nonReentrant whenNotPaused returns (uint256 executed)
    {
        _checkKeeper();
        if (ids.length != targets.length || ids.length != datas.length) revert BatchLengthMismatch();
        for (uint256 i = 0; i < ids.length; ++i) {
            try this.executeFor(ids[i], targets[i], datas[i], msg.sender) {
                ++executed;
            } catch {
                emit BatchItemFailed(ids[i]);
            }
        }
    }

    /// @dev Only callable by this contract (through executeMany) so a revert can be caught per item.
    ///      Reentrancy protection comes from executeMany holding the lock; no one else can call this.
    function executeFor(uint256 id, address target, bytes calldata data, address keeper) external {
        if (msg.sender != address(this)) revert NotSelf();
        _execute(id, target, data, keeper);
    }

    function _execute(uint256 id, address target, bytes calldata data, address keeper) private {
        Order storage o = _openOrder(id);
        if (block.timestamp >= o.expiry) revert IArcTradeErrors.OrderExpired(id);
        (uint256 price,) = currentPrice(o.base);
        _raisePeak(id, o, price);
        if (!_triggered(o, price)) revert NotTriggered();
        if (o.orderType == OrderType.STOP_LIMIT && !o.stopActivated) {
            o.stopActivated = true;
            emit StopActivated(id, price);
        }
        uint256 minOut = _orderMinOut(o, price);
        address tokenIn = o.side == Side.BUY ? quote : o.base;
        address tokenOut = o.side == Side.BUY ? o.base : quote;
        // The order is closed before any outside code runs. A swap that fails reverts this with everything else.
        o.status = Status.EXECUTED;
        o.executedAt = _time(block.timestamp);
        (uint256 net, uint256 fee) = _swap(tokenIn, tokenOut, o.amountIn, minOut, target, data, keeper);
        o.amountOut = net;
        // Realized price uses the owner's net proceeds (or net purchased base), not gross output.
        // An enum comparison, not a balance or amount that someone could nudge.
        // slither-disable-next-line incorrect-equality
        o.executionPrice = o.side == Side.BUY
            ? _realizedPrice(o.base, net, o.amountIn)
            : _realizedPrice(o.base, o.amountIn, net);
        IERC20(tokenOut).safeTransfer(o.owner, net);
        if (fee != 0) IERC20(tokenOut).safeTransfer(keeper, fee);
        emit OrderExecuted(id, o.owner, keeper, o.amountIn, net, fee, o.executionPrice);
    }

    /// @notice Permanently activates an open stop-limit order when its stop condition is met.
    function activateStop(uint256 id) external nonReentrant whenNotPaused {
        Order storage o = _openOrder(id);
        if (block.timestamp >= o.expiry) revert IArcTradeErrors.OrderExpired(id);
        if (o.orderType != OrderType.STOP_LIMIT || o.stopActivated) revert InvalidParameters();
        (uint256 price,) = currentPrice(o.base);
        if (price > o.triggerPrice) revert NotTriggered();
        o.stopActivated = true;
        emit StopActivated(id, price);
    }

    /// @notice Persists a higher trailing peak; callable even while globally paused.
    function pokeTrailing(uint256 id) external nonReentrant {
        Order storage o = _openOrder(id);
        if (o.orderType != OrderType.TRAILING_STOP) revert InvalidParameters();
        if (block.timestamp >= o.expiry) revert IArcTradeErrors.OrderExpired(id);
        (uint256 price,) = currentPrice(o.base);
        _raisePeak(id, o, price);
    }

    /// @notice Cancels the caller's open order and refunds its full input, including while paused.
    function cancelOrder(uint256 id) external nonReentrant {
        Order storage o = _openOrder(id);
        if (o.owner != _user()) revert NotOrderOwner();
        o.status = Status.CANCELLED;
        IERC20(o.side == Side.BUY ? quote : o.base).safeTransfer(o.owner, o.amountIn);
        emit OrderCancelled(id, o.owner, o.amountIn);
    }

    /// @notice Marks an expired open order and refunds its owner without requiring an oracle.
    function expireOrder(uint256 id) external nonReentrant {
        Order storage o = _openOrder(id);
        if (block.timestamp < o.expiry) revert NotExpired();
        o.status = Status.EXPIRED;
        IERC20(o.side == Side.BUY ? quote : o.base).safeTransfer(o.owner, o.amountIn);
        emit OrderExpired(id, o.owner, o.amountIn);
    }

    /// @notice Returns an existing order, including its final execution accounting.
    function getOrder(uint256 id) external view returns (Order memory) {
        if (_orders[id].owner == address(0)) revert InvalidOrder(id);
        return _orders[id];
    }

    /// @notice Lists all order IDs created by an account. Unbounded for heavy users: prefer the paged view.
    function getOrderIds(address account) external view returns (uint256[] memory) { return _orderIds[account]; }

    /// @notice Number of orders an account has created.
    function orderCount(address account) external view returns (uint256) { return _orderIds[account].length; }

    /// @notice A page of an account's order IDs, oldest first. Out-of-range pages are empty.
    function getOrderIdsPage(address account, uint256 offset, uint256 limit) external view returns (uint256[] memory page) {
        return _page(_orderIds[account], offset, limit);
    }

    /// @notice Reads many orders in one call. Unknown ids come back as empty structs (owner is the zero address).
    function getOrders(uint256[] calldata ids) external view returns (Order[] memory out) {
        out = new Order[](ids.length);
        for (uint256 i = 0; i < ids.length; ++i) out[i] = _orders[ids[i]];
    }

    /// @notice Previews trigger and minimum output, using a virtual higher trailing peak.
    /// @dev External so checkOrder can catch feed failures and malformed oracle responses.
    function previewOrder(uint256 id) external view returns (bool triggered, uint256 price18, uint256 minOut) {
        Order storage o = _orders[id];
        if (o.owner == address(0)) revert InvalidOrder(id);
        (price18,) = currentPrice(o.base);
        triggered = _triggered(o, price18);
        minOut = _orderMinOut(o, price18);
    }

    /// @notice Returns reason 0 ready, 1 not open, 2 expired, 3 not triggered, 4 oracle unavailable, 5 paused.
    /// @dev Readiness does not guarantee a target quote or swap fill; feed failures never propagate.
    function checkOrder(uint256 id) external view returns (bool executable, uint8 reasonCode, uint256 price18, uint256 minOut) {
        Order storage o = _orders[id];
        if (o.owner == address(0) || o.status != Status.OPEN) return (false, 1, 0, 0);
        if (block.timestamp >= o.expiry) return (false, 2, 0, 0);
        if (paused()) return (false, 5, 0, 0);
        try this.previewOrder(id) returns (bool triggered, uint256 price, uint256 minimum) {
            return (triggered, triggered ? 0 : 3, price, minimum);
        } catch { return (false, 4, 0, 0); }
    }

    /// @notice Escrows up to maxDcaBuys recurring quote-token buys; a zero first execution means now.
    function createDca(
        address base, uint256 amountPerBuy, uint16 numBuys, uint32 interval,
        uint40 firstExecution, uint16 maxSlip, uint256 maxPrice
    ) external nonReentrant whenNotPaused returns (uint256 id) {
        if (base == quote || amountPerBuy == 0 || numBuys == 0 || numBuys > maxDcaBuys || interval < minDcaInterval || maxPrice > MAX_USER_PRICE) {
            revert InvalidParameters();
        }
        _validateSlippage(maxSlip);
        currentPrice(base);
        _checkMinimum(amountPerBuy);
        uint256 budget = amountPerBuy * numBuys;
        id = nextDcaId++;
        Dca storage d = _dcas[id];
        d.owner = _user();
        d.base = base;
        d.amountPerBuy = amountPerBuy;
        d.budgetRemaining = budget;
        d.interval = interval;
        d.nextExecution = firstExecution == 0 ? _time(block.timestamp) : firstExecution;
        d.maxSlippageBps = maxSlip;
        d.maxPrice = maxPrice;
        d.status = DcaStatus.ACTIVE;
        d.createdAt = _time(block.timestamp);
        _dcaIds[_user()].push(id);
        _pull(quote, budget);
        emit DcaCreated(id, _user(), d);
    }

    /// @notice Executes one due purchase, paying the keeper in base tokens from the output.
    function executeDca(uint256 id, address target, bytes calldata data) external nonReentrant whenNotPaused {
        _checkKeeper();
        _executeDca(id, target, data, msg.sender);
    }

    function _executeDca(uint256 id, address target, bytes calldata data, address keeper) private {
        Dca storage d = _existingDca(id);
        if (d.status != DcaStatus.ACTIVE || d.budgetRemaining == 0) revert DcaNotActive();
        if (block.timestamp < d.nextExecution) revert DcaNotDue();
        (uint256 price,) = currentPrice(d.base);
        if (d.maxPrice != 0 && price > d.maxPrice) revert PriceAboveCap(price, d.maxPrice);
        uint256 amountIn = Math.min(d.amountPerBuy, d.budgetRemaining);
        uint256 minOut = _floor(baseForQuote(d.base, amountIn, price), d.maxSlippageBps);
        // The budget and the schedule move on before any outside code runs; a failed swap reverts them.
        d.budgetRemaining -= amountIn;
        d.totalSpent += amountIn;
        ++d.executions;
        uint256 scheduled = uint256(d.nextExecution) + d.interval;
        d.nextExecution = _time(scheduled <= block.timestamp ? block.timestamp + d.interval : scheduled);
        if (d.budgetRemaining == 0) d.status = DcaStatus.COMPLETED;
        (uint256 net, uint256 fee) = _swap(quote, d.base, amountIn, minOut, target, data, keeper);
        d.totalBought += net;
        IERC20(d.base).safeTransfer(d.owner, net);
        if (fee != 0) IERC20(d.base).safeTransfer(keeper, fee);
        emit DcaExecuted(id, d.owner, keeper, amountIn, net, fee, d.nextExecution);
        // An enum comparison, not a balance or amount that someone could nudge.
        // slither-disable-next-line incorrect-equality
        if (d.status == DcaStatus.COMPLETED) emit DcaCompleted(id);
    }

    /// @notice Pauses only the caller's active recurring plan.
    function pauseDca(uint256 id) external nonReentrant {
        Dca storage d = _ownedDca(id);
        if (d.status != DcaStatus.ACTIVE) revert DcaNotActive();
        d.status = DcaStatus.PAUSED;
        emit DcaPaused(id);
    }

    /// @notice Resumes the caller's paused plan without scheduling in the past.
    function resumeDca(uint256 id) external nonReentrant {
        Dca storage d = _ownedDca(id);
        if (d.status != DcaStatus.PAUSED) revert DcaNotPaused();
        d.status = DcaStatus.ACTIVE;
        d.nextExecution = _time(Math.max(d.nextExecution, block.timestamp));
        emit DcaResumed(id, d.nextExecution);
    }

    /// @notice Cancels the caller's active or paused plan and refunds all unused quote tokens.
    function cancelDca(uint256 id) external nonReentrant {
        Dca storage d = _ownedDca(id);
        if (d.status != DcaStatus.ACTIVE && d.status != DcaStatus.PAUSED) revert DcaNotCancellable();
        uint256 refund = d.budgetRemaining;
        d.budgetRemaining = 0;
        d.status = DcaStatus.CANCELLED;
        IERC20(quote).safeTransfer(d.owner, refund);
        emit DcaCancelled(id, d.owner, refund);
    }

    /// @notice Returns an existing recurring plan and its accumulated net purchases.
    function getDca(uint256 id) external view returns (Dca memory) {
        if (_dcas[id].owner == address(0)) revert InvalidDca(id);
        return _dcas[id];
    }

    /// @notice Lists all recurring plan IDs created by an account. Unbounded for heavy users: prefer the paged view.
    function getDcaIds(address account) external view returns (uint256[] memory) { return _dcaIds[account]; }

    /// @notice Number of recurring plans an account has created.
    function dcaCount(address account) external view returns (uint256) { return _dcaIds[account].length; }

    /// @notice A page of an account's plan IDs, oldest first. Out-of-range pages are empty.
    function getDcaIdsPage(address account, uint256 offset, uint256 limit) external view returns (uint256[] memory page) {
        return _page(_dcaIds[account], offset, limit);
    }

    /// @notice Previews a plan's oracle price and net minimum; reverts for unavailable oracle data.
    function previewDca(uint256 id) external view returns (uint256 price18, uint256 minOut) {
        Dca storage d = _dcas[id];
        if (d.owner == address(0)) revert InvalidDca(id);
        (price18,) = currentPrice(d.base);
        minOut = _floor(baseForQuote(d.base, Math.min(d.amountPerBuy, d.budgetRemaining), price18), d.maxSlippageBps);
    }

    /// @notice Returns reason 0 ready, 1 not active, 2 not due, 3 above cap, 4 oracle unavailable, 5 paused.
    function checkDca(uint256 id) external view returns (bool executable, uint8 reasonCode, uint256 price18, uint256 minOut) {
        Dca storage d = _dcas[id];
        if (d.owner == address(0) || d.status != DcaStatus.ACTIVE || d.budgetRemaining == 0) return (false, 1, 0, 0);
        if (block.timestamp < d.nextExecution) return (false, 2, 0, 0);
        if (paused()) return (false, 5, 0, 0);
        try this.previewDca(id) returns (uint256 price, uint256 minimum) {
            if (d.maxPrice != 0 && price > d.maxPrice) return (false, 3, price, minimum);
            return (true, 0, price, minimum);
        } catch { return (false, 4, 0, 0); }
    }

    function _usdPrice18(address token) private view returns (uint256 price, uint256 updatedAt) {
        TokenConfig memory c = tokenConfigs[token];
        if (c.feed == address(0)) revert TokenNotSupported(token);
        // Assigned in the try branch; the catch branch reverts, so it is never read unset.
        // slither-disable-next-line uninitialized-local
        int256 answer;
        // startedAt is not used: freshness comes from updatedAt and the round check below.
        // slither-disable-next-line unused-return
        try AggregatorV3Interface(c.feed).latestRoundData() returns (
            uint80 roundId, int256 a, uint256, uint256 timestamp, uint80 answeredInRound
        ) {
            answer = a;
            updatedAt = timestamp;
            // An answer carried over from an earlier round is not a fresh price.
            if (answeredInRound < roundId) revert StalePrice(token);
        } catch { revert InvalidPrice(token); }
        if (answer <= 0) revert InvalidPrice(token);
        if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > c.maxStaleness) {
            revert StalePrice(token);
        }
        if (c.feedDecimals <= 18) {
            uint256 scale = _pow10(18 - c.feedDecimals);
            if (uint256(answer) > type(uint256).max / scale) revert InvalidPrice(token);
            price = Math.mulDiv(uint256(answer), scale, 1);
        } else {
            price = Math.mulDiv(uint256(answer), 1, _pow10(c.feedDecimals - 18));
        }
        if (price == 0) revert InvalidPrice(token);
    }

    function _validateOrderPrices(CreateParams calldata p, uint256 price) private pure {
        if (p.triggerPrice > MAX_USER_PRICE || p.limitPrice > MAX_USER_PRICE) revert InvalidParameters();
        if (p.orderType == OrderType.TRAILING_STOP) {
            if (p.trailBps < 10 || p.trailBps > 5000 || p.triggerPrice != 0 || p.limitPrice != 0) revert InvalidParameters();
            return;
        }
        if (p.triggerPrice == 0 || p.trailBps != 0) revert InvalidParameters();
        if (p.orderType == OrderType.STOP_LIMIT || p.orderType == OrderType.OCO) {
            if (p.limitPrice == 0) revert InvalidParameters();
        } else if (p.limitPrice != 0) revert InvalidParameters();
        if (p.orderType == OrderType.STOP_LOSS || p.orderType == OrderType.STOP_LIMIT) {
            if (p.triggerPrice >= price) revert InvalidParameters();
        }
        if (p.orderType == OrderType.TAKE_PROFIT && p.triggerPrice <= price) revert InvalidParameters();
        if (p.orderType == OrderType.STOP_LIMIT && p.limitPrice > p.triggerPrice) revert InvalidParameters();
        if (p.orderType == OrderType.OCO && !(p.triggerPrice < price && price < p.limitPrice)) revert InvalidParameters();
    }

    function _triggered(Order storage o, uint256 price) private view returns (bool) {
        if (o.orderType == OrderType.LIMIT) return o.side == Side.BUY ? price <= o.triggerPrice : price >= o.triggerPrice;
        if (o.orderType == OrderType.TAKE_PROFIT) return price >= o.triggerPrice;
        if (o.orderType == OrderType.STOP_LIMIT) return o.stopActivated || price <= o.triggerPrice;
        if (o.orderType == OrderType.TRAILING_STOP) {
            uint256 peak = Math.max(o.peakPrice, price);
            return price <= Math.mulDiv(peak, BPS - o.trailBps, BPS);
        }
        if (o.orderType == OrderType.OCO) return price <= o.triggerPrice || price >= o.limitPrice;
        return price <= o.triggerPrice;
    }

    function _orderMinOut(Order storage o, uint256 price) private view returns (uint256 minimum) {
        minimum = _floor(_convert(o, price), o.maxSlippageBps);
        // Zero on purpose: it means the order type set no price of its own.
        // slither-disable-next-line uninitialized-local
        uint256 userPrice;
        if (o.orderType == OrderType.LIMIT || o.orderType == OrderType.TAKE_PROFIT) userPrice = o.triggerPrice;
        else if (o.orderType == OrderType.STOP_LIMIT) userPrice = o.limitPrice;
        else if (o.orderType == OrderType.OCO && price >= o.limitPrice) userPrice = o.limitPrice;
        if (userPrice != 0) minimum = Math.max(minimum, _convert(o, userPrice));
    }

    function _convert(Order storage o, uint256 price) private view returns (uint256) {
        return o.side == Side.BUY ? baseForQuote(o.base, o.amountIn, price) : quoteForBase(o.base, o.amountIn, price);
    }

    function _raisePeak(uint256 id, Order storage o, uint256 price) private {
        if (o.orderType == OrderType.TRAILING_STOP && price > o.peakPrice) {
            o.peakPrice = price;
            emit TrailingPeakUpdated(id, price);
        }
    }

    function _swap(
        address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address target, bytes calldata data, address keeper
    ) private returns (uint256 net, uint256 fee) {
        if (!swapTargets[target]) revert SwapTargetNotAllowed(target);
        // The protocol fee is always taken in the quote token (USDC), never in the traded coin. When the quote token is
        // being spent (buys and DCA) it comes out of the spend before the swap: the router is paid amountIn minus the fee,
        // and the user's minimum output is scaled to that smaller spend, so a limit price still means the price paid for
        // the part that was swapped. When the quote token is being bought (sells) it comes out of the output below.
        // The flat keeper fee follows the same rule: always USDC, from the spend of a buy and from the output of a sell.
        uint256 inputFee;
        uint256 flatFee;
        if (tokenIn == quote) {
            if (platformFeeBps != 0) inputFee = Math.mulDiv(amountIn, platformFeeBps, BPS);
            flatFee = Math.min(keeperFlatFee, amountIn / FLAT_FEE_SHARE_DIVISOR);
        }
        uint256 swapIn = amountIn - inputFee - flatFee;
        if (inputFee + flatFee != 0) minOut = Math.mulDiv(minOut, swapIn, amountIn);
        uint256 inputBefore = IERC20(tokenIn).balanceOf(address(this));
        uint256 outputBefore = IERC20(tokenOut).balanceOf(address(this));
        IERC20(tokenIn).forceApprove(target, swapIn);
        // The balance differences measure what the router really took and paid. Every path into this function, and every
        // other function here that moves tokens, is nonReentrant, so the router cannot re-enter to skew them.
        // slither-disable-next-line reentrancy-balance
        (bool success, bytes memory result) = target.call(data);
        IERC20(tokenIn).forceApprove(target, 0);
        if (!success) {
            if (result.length == 0) revert SwapFailed();
            assembly ("memory-safe") { revert(add(result, 32), mload(result)) }
        }
        uint256 inputAfter = IERC20(tokenIn).balanceOf(address(this));
        if (inputAfter > inputBefore) revert PartialFill(0, swapIn);
        uint256 spent = inputBefore - inputAfter;
        if (spent != swapIn) revert PartialFill(spent, swapIn);
        uint256 outputAfter = IERC20(tokenOut).balanceOf(address(this));
        if (outputAfter < outputBefore) revert InvalidBalanceDelta();
        uint256 received = outputAfter - outputBefore;
        fee = Math.mulDiv(received, keeperFeeBps, BPS);
        uint256 protocolFee = tokenOut == quote && platformFeeBps != 0 ? Math.mulDiv(received, platformFeeBps, BPS) : 0;
        // A sell pays the flat fee out of its USDC output; a buy already paid it out of the spend above.
        uint256 outputFlat = tokenOut == quote ? Math.min(keeperFlatFee, received / FLAT_FEE_SHARE_DIVISOR) : 0;
        net = received - fee - protocolFee - outputFlat;
        if (net < minOut) revert InsufficientOutput(net, minOut);
        // Prevent zero-sized realized-price denominators and dust executions paying nothing to users.
        // A refusal guard on an exact zero, so nothing depends on it being reached by rounding.
        // slither-disable-next-line incorrect-equality
        if (net == 0) revert InsufficientOutput(0, Math.max(minOut, 1));
        if (inputFee != 0) {
            IERC20(tokenIn).safeTransfer(treasury, inputFee);
            emit PlatformFeePaid(tokenIn, treasury, inputFee);
        }
        if (protocolFee != 0) {
            IERC20(tokenOut).safeTransfer(treasury, protocolFee);
            emit PlatformFeePaid(tokenOut, treasury, protocolFee);
        }
        flatFee += outputFlat;
        if (flatFee != 0) {
            IERC20(quote).safeTransfer(keeper, flatFee);
            emit KeeperFlatFeePaid(keeper, flatFee);
        }
    }

    /// @dev The account a user function acts for. Normally the caller. When the trusted forwarder calls, it has checked the user's
    ///      signature and appended the user's address to the calldata. Keeper and owner functions never use this: they read msg.sender.
    function _user() private view returns (address user) {
        user = msg.sender;
        if (user == trustedForwarder && msg.data.length >= 24) {
            assembly ("memory-safe") { user := shr(96, calldataload(sub(calldatasize(), 20))) }
        }
    }

    function _checkKeeper() private view {
        if (keeperAllowlistEnabled && !authorizedKeepers[msg.sender]) revert KeeperNotAuthorized();
    }

    function _pull(address token, uint256 amount) private {
        uint256 beforeBalance = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(_user(), address(this), amount);
        uint256 afterBalance = IERC20(token).balanceOf(address(this));
        if (afterBalance < beforeBalance || afterBalance - beforeBalance != amount) revert TransferAmountMismatch();
        uint256 cap = escrowCap[token];
        if (cap != 0 && afterBalance > cap) revert EscrowCapExceeded(token, cap);
    }

    function _realizedPrice(address base, uint256 baseAmount, uint256 quoteAmount) private view returns (uint256) {
        uint8 bd = tokenConfigs[base].tokenDecimals;
        uint8 qd = tokenConfigs[quote].tokenDecimals;
        if (bd >= qd) return Math.mulDiv(quoteAmount, WAD * _pow10(bd - qd), baseAmount);
        return Math.mulDiv(Math.mulDiv(quoteAmount, WAD, baseAmount), 1, _pow10(qd - bd));
    }

    function _openOrder(uint256 id) private view returns (Order storage o) {
        o = _orders[id];
        if (o.owner == address(0)) revert InvalidOrder(id);
        if (o.status != Status.OPEN) revert OrderNotOpen(id);
    }

    function _existingDca(uint256 id) private view returns (Dca storage d) {
        d = _dcas[id];
        if (d.owner == address(0)) revert InvalidDca(id);
    }

    function _ownedDca(uint256 id) private view returns (Dca storage d) {
        d = _existingDca(id);
        if (d.owner != _user()) revert NotDcaOwner();
    }

    function _floor(uint256 amount, uint16 slippage) private pure returns (uint256) {
        return Math.mulDiv(amount, BPS - slippage, BPS);
    }

    function _validateSlippage(uint16 slippage) private view {
        if (slippage == 0 || slippage > maxSlippageBps) revert InvalidParameters();
    }

    function _pow10(uint8 exponent) private pure returns (uint256) { return 10 ** uint256(exponent); }

    function _checkMinimum(uint256 valueInQuote) private view {
        uint256 minimum = minOrderQuote;
        if (valueInQuote < minimum) revert OrderTooSmall(valueInQuote, minimum);
    }

    function _page(uint256[] storage ids, uint256 offset, uint256 limit) private view returns (uint256[] memory page) {
        uint256 total = ids.length;
        if (offset >= total || limit == 0) return new uint256[](0);
        uint256 end = offset + limit > total ? total : offset + limit;
        page = new uint256[](end - offset);
        for (uint256 i = offset; i < end; ++i) page[i - offset] = ids[i];
    }

    function _time(uint256 timestamp) private pure returns (uint40) {
        if (timestamp > type(uint40).max) revert TimestampOverflow();
        return uint40(timestamp);
    }
}
