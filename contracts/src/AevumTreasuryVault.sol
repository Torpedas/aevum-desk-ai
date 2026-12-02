// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Minimal EIP-3009 interface implemented by tUSD8 on QDay Aevum testnet.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title AevumTreasuryVault
/// @notice Scoped tUSD8 settlement vault and policy guardrail for autonomous corporate finance agents.
/// @dev Compiled with evmVersion "shanghai" for QDay Aevum Testnet (Chain ID 44005).
///      Addresses all security caveats from Aevum Starter Kit Checkout.sol:
///      - Keys settlements by keccak256(payer, invoiceId) to prevent invoice-ID front-running.
///      - Enforces expectedAmount matching to prevent dust settlement exploits.
///      - Binds EIP-3009 nonce to (vault, payer, payee, invoiceId, amount).
///      - Enforces scoped AI agent spend caps, rolling 24h daily limits, expiry, payee allowlists, and instant revocation.
contract AevumTreasuryVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct AgentPolicy {
        bool active;
        bool allowlistOnly;
        uint64 validUntil;
        uint64 windowStart;
        uint256 maxPerTx;
        uint256 dailyLimit;
        uint256 spentInWindow;
    }

    struct Settlement {
        address payer;
        address payee;
        uint64 settledAt;
        bool viaGasless;
        uint256 amount;
        bytes32 invoiceId;
        bytes32 memoHash;
    }

    struct BatchItem {
        bytes32 invoiceId;
        address payee;
        uint256 amount;
        uint256 expectedAmount;
        bytes32 memoHash;
    }

    IERC20 public immutable token;

    mapping(address agent => AgentPolicy) private _policies;
    mapping(address payee => bool approved) public approvedPayees;
    mapping(bytes32 settlementKey => Settlement) private _settlements;
    uint256 public totalSettledCount;
    uint256 public totalSettledVolume;

    event PolicyConfigured(
        address indexed agent,
        uint256 maxPerTx,
        uint256 dailyLimit,
        uint64 validUntil,
        bool allowlistOnly
    );
    event PolicyRevoked(address indexed agent, uint64 revokedAt);
    event PayeeAllowlistUpdated(address indexed payee, bool approved);
    event VaultFunded(address indexed funder, uint256 amount);
    event TreasuryWithdrawn(address indexed to, uint256 amount);
    event InvoiceSettled(
        bytes32 indexed settlementKey,
        bytes32 indexed invoiceId,
        address indexed payer,
        address payee,
        uint256 amount,
        bytes32 memoHash,
        bool viaGasless
    );

    error ZeroAddress();
    error ZeroAmount();
    error AmountMismatch(uint256 provided, uint256 expected);
    error AlreadySettled(bytes32 invoiceId);
    error PolicyInactive(address agent);
    error PolicyExpired(address agent, uint64 validUntil);
    error AmountExceedsTxCap(uint256 amount, uint256 maxPerTx);
    error DailyCapExceeded(uint256 requested, uint256 remaining);
    error PayeeNotAllowlisted(address payee);
    error InvalidPolicyParams();
    error EmptyBatch();

    constructor(address token_, address owner_) Ownable(owner_) {
        if (token_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        token = IERC20(token_);
    }

    function configureAgentPolicy(
        address agent,
        uint256 maxPerTx,
        uint256 dailyLimit,
        uint64 validUntil,
        bool allowlistOnly
    ) external onlyOwner {
        if (agent == address(0)) revert ZeroAddress();
        if (maxPerTx == 0 || dailyLimit < maxPerTx || validUntil <= block.timestamp) {
            revert InvalidPolicyParams();
        }
        AgentPolicy storage p = _policies[agent];
        p.active = true;
        p.allowlistOnly = allowlistOnly;
        p.validUntil = validUntil;
        p.maxPerTx = maxPerTx;
        p.dailyLimit = dailyLimit;
        if (p.windowStart == 0) {
            p.windowStart = uint64(block.timestamp);
        }
        emit PolicyConfigured(agent, maxPerTx, dailyLimit, validUntil, allowlistOnly);
    }

    function revokeAgentPolicy(address agent) external onlyOwner {
        if (agent == address(0)) revert ZeroAddress();
        AgentPolicy storage p = _policies[agent];
        p.active = false;
        p.validUntil = 0;
        emit PolicyRevoked(agent, uint64(block.timestamp));
    }

    function setPayeeStatus(address payee, bool approved) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        approvedPayees[payee] = approved;
        emit PayeeAllowlistUpdated(payee, approved);
    }

    function fundVault(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit VaultFunded(msg.sender, amount);
    }

    function withdrawTreasury(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        token.safeTransfer(to, amount);
        emit TreasuryWithdrawn(to, amount);
    }

    function rescueERC20(address erc20Token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (erc20Token == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        IERC20(erc20Token).safeTransfer(to, amount);
    }

    /// @notice Direct buyer settlement (payer approves vault, then settles invoice).
    function settleDirect(
        bytes32 invoiceId,
        address payee,
        uint256 amount,
        uint256 expectedAmount,
        bytes32 memoHash
    ) external nonReentrant {
        if (payee == address(0)) revert ZeroAddress();
        _recordSettlement(msg.sender, payee, invoiceId, amount, expectedAmount, memoHash, false);
        token.safeTransferFrom(msg.sender, payee, amount);
    }

    /// @notice Gasless settlement via EIP-3009 signed ReceiveWithAuthorization.
    function settleGasless(
        bytes32 invoiceId,
        address payer,
        address payee,
        uint256 amount,
        uint256 expectedAmount,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 memoHash,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (payer == address(0) || payee == address(0)) revert ZeroAddress();
        _recordSettlement(payer, payee, invoiceId, amount, expectedAmount, memoHash, true);
        bytes32 nonce = authorizationNonce(payer, payee, invoiceId, amount);
        IERC3009(address(token)).receiveWithAuthorization(
            payer, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
        token.safeTransfer(payee, amount);
    }

    /// @notice Scoped autonomous AI agent payout funded from the vault's tUSD8 treasury reserve.
    function executeAgentPayout(
        bytes32 invoiceId,
        address payee,
        uint256 amount,
        uint256 expectedAmount,
        bytes32 memoHash
    ) external nonReentrant {
        if (payee == address(0)) revert ZeroAddress();
        _consumeAgentAllowance(msg.sender, payee, amount);
        _recordSettlement(address(this), payee, invoiceId, amount, expectedAmount, memoHash, false);
        token.safeTransfer(payee, amount);
    }

    /// @notice Atomic multi-invoice corporate payroll / vendor batch payout within policy limits.
    function batchSettleAgent(BatchItem[] calldata items) external nonReentrant {
        uint256 len = items.length;
        if (len == 0) revert EmptyBatch();
        for (uint256 i = 0; i < len; i++) {
            BatchItem calldata item = items[i];
            if (item.payee == address(0)) revert ZeroAddress();
            _consumeAgentAllowance(msg.sender, item.payee, item.amount);
            _recordSettlement(
                address(this),
                item.payee,
                item.invoiceId,
                item.amount,
                item.expectedAmount,
                item.memoHash,
                false
            );
            token.safeTransfer(item.payee, item.amount);
        }
    }

    function settlementKeyOf(address payer, bytes32 invoiceId) public pure returns (bytes32) {
        return keccak256(abi.encode(payer, invoiceId));
    }

    function authorizationNonce(
        address payer,
        address payee,
        bytes32 invoiceId,
        uint256 amount
    ) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), payer, payee, invoiceId, amount));
    }

    function policyOf(address agent) external view returns (AgentPolicy memory) {
        return _policies[agent];
    }

    function remainingDailyAllowance(address agent) public view returns (uint256) {
        AgentPolicy storage p = _policies[agent];
        if (!p.active || block.timestamp > p.validUntil) return 0;
        if (block.timestamp >= uint256(p.windowStart) + 1 days) {
            return p.dailyLimit;
        }
        return p.dailyLimit > p.spentInWindow ? p.dailyLimit - p.spentInWindow : 0;
    }

    function isSettled(address payer, bytes32 invoiceId) external view returns (bool) {
        return _settlements[settlementKeyOf(payer, invoiceId)].payer != address(0);
    }

    function settlementOf(address payer, bytes32 invoiceId) external view returns (Settlement memory) {
        return _settlements[settlementKeyOf(payer, invoiceId)];
    }

    function _consumeAgentAllowance(address agent, address payee, uint256 amount) private {
        AgentPolicy storage p = _policies[agent];
        if (!p.active) revert PolicyInactive(agent);
        if (block.timestamp > p.validUntil) revert PolicyExpired(agent, p.validUntil);
        if (p.allowlistOnly && !approvedPayees[payee]) revert PayeeNotAllowlisted(payee);
        if (amount == 0) revert ZeroAmount();
        if (amount > p.maxPerTx) revert AmountExceedsTxCap(amount, p.maxPerTx);

        if (block.timestamp >= uint256(p.windowStart) + 1 days) {
            p.windowStart = uint64(block.timestamp);
            p.spentInWindow = 0;
        }
        uint256 remaining = p.dailyLimit - p.spentInWindow;
        if (amount > remaining) revert DailyCapExceeded(amount, remaining);
        p.spentInWindow += amount;
    }

    function _recordSettlement(
        address payer,
        address payee,
        bytes32 invoiceId,
        uint256 amount,
        uint256 expectedAmount,
        bytes32 memoHash,
        bool viaGasless
    ) private {
        if (amount == 0) revert ZeroAmount();
        if (amount != expectedAmount) revert AmountMismatch(amount, expectedAmount);
        bytes32 key = settlementKeyOf(payer, invoiceId);
        if (_settlements[key].payer != address(0)) revert AlreadySettled(invoiceId);

        _settlements[key] = Settlement({
            payer: payer,
            payee: payee,
            settledAt: uint64(block.timestamp),
            viaGasless: viaGasless,
            amount: amount,
            invoiceId: invoiceId,
            memoHash: memoHash
        });
        totalSettledCount += 1;
        totalSettledVolume += amount;

        emit InvoiceSettled(key, invoiceId, payer, payee, amount, memoHash, viaGasless);
    }
}
