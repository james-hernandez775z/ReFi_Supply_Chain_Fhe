pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract ReFiSupplyChainFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;
    uint256 public cooldownSeconds = 60; // Default 1 minute cooldown

    bool public paused;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public isBatchOpen;
    mapping(uint256 => euint32) public encryptedScores; // batchId => encrypted score
    mapping(uint256 => uint256) public voteCounts;     // batchId => number of votes

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event CooldownSecondsChanged(uint256 oldCooldown, uint256 newCooldown);
    event ContractPaused(address indexed account);
    event ContractUnpaused(address indexed account);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event DataSubmitted(address indexed provider, uint256 indexed batchId, bytes32 encryptedData);
    event VoteSubmitted(address indexed provider, uint256 indexed batchId, bytes32 encryptedVote);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId, bytes32 stateHash);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 score, uint256 voteCount);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosedOrInvalid();
    error BatchNotOpen();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidBatchId();
    error InvalidCooldown();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        if (newCooldownSeconds == 0) revert InvalidCooldown();
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsChanged(oldCooldown, newCooldownSeconds);
    }

    function pause() external onlyOwner {
        paused = true;
        emit ContractPaused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit ContractUnpaused(msg.sender);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        isBatchOpen[currentBatchId] = true;
        encryptedScores[currentBatchId] = FHE.asEuint32(0);
        voteCounts[currentBatchId] = 0;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner {
        if (!isBatchOpen[batchId]) revert BatchClosedOrInvalid();
        isBatchOpen[batchId] = false;
        emit BatchClosed(batchId);
    }

    function submitData(uint256 batchId, euint32 encryptedData) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (!isBatchOpen[batchId]) revert BatchNotOpen();
        lastSubmissionTime[msg.sender] = block.timestamp;
        // In a real system, encryptedData would be stored and processed.
        // For this example, we just emit an event.
        emit DataSubmitted(msg.sender, batchId, encryptedData.toBytes32());
    }

    function submitVote(uint256 batchId, euint32 encryptedVoteValue) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (!isBatchOpen[batchId]) revert BatchNotOpen();
        lastSubmissionTime[msg.sender] = block.timestamp;

        encryptedScores[batchId] = encryptedScores[batchId].add(encryptedVoteValue);
        voteCounts[batchId]++;

        emit VoteSubmitted(msg.sender, batchId, encryptedVoteValue.toBytes32());
    }

    function requestBatchResultDecryption(uint256 batchId) external onlyOwner whenNotPaused checkDecryptionCooldown {
        if (isBatchOpen[batchId]) revert BatchNotOpen(); // Must be closed to request decryption
        if (voteCounts[batchId] == 0) revert InvalidBatchId(); // No votes to decrypt

        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        euint32 encryptedScore = encryptedScores[batchId];
        euint32 encryptedVoteCount = FHE.asEuint32(voteCounts[batchId]);

        bytes32[] memory cts = new bytes32[](2);
        cts[0] = encryptedScore.toBytes32();
        cts[1] = encryptedVoteCount.toBytes32();

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        decryptionContexts[requestId] = DecryptionContext({
            batchId: batchId,
            stateHash: stateHash,
            processed: false
        });

        emit DecryptionRequested(requestId, batchId, stateHash);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) external {
        // @dev Replay protection: ensure this callback hasn't been processed for this requestId
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        // @dev State verification: ensure the contract state relevant to this decryption request
        // has not changed since the request was made. This prevents decrypting stale data.
        DecryptionContext memory ctx = decryptionContexts[requestId];
        euint32 currentEncryptedScore = encryptedScores[ctx.batchId];
        euint32 currentEncryptedVoteCount = FHE.asEuint32(voteCounts[ctx.batchId]);

        bytes32[] memory currentCts = new bytes32[](2);
        currentCts[0] = currentEncryptedScore.toBytes32();
        currentCts[1] = currentEncryptedVoteCount.toBytes32();

        bytes32 currentStateHash = _hashCiphertexts(currentCts);
        if (currentStateHash != ctx.stateHash) revert StateMismatch();

        // Verify the proof of decryption
        FHE.checkSignatures(requestId, cleartexts, proof);

        // Decode cleartexts in the same order they were encrypted
        uint256 score = abi.decode(cleartexts[:32], (uint256));
        uint256 voteCount = abi.decode(cleartexts[32:64], (uint256));

        // Finalize
        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, ctx.batchId, score, voteCount);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 storage val) internal {
        if (!FHE.isInitialized(val)) {
            val = FHE.asEuint32(0);
        }
    }

    function _requireInitialized(euint32 val) internal pure {
        if (!FHE.isInitialized(val)) revert("FHE: not initialized");
    }
}