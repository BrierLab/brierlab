// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Brier Lab seal registry
/// @notice A public, append-only list of forecast batch fingerprints.
///
/// Before a batch of forecasts is published, each forecast is hashed with
/// SHA-256 and the hashes are folded into one Merkle root. The lab writes that
/// root here. The block time of that write is then a public fact: every
/// forecast in the batch existed, in exactly that form, no later than it.
///
/// Anyone, including another contract, can then check a single forecast
/// against a root with `proves`, without trusting the lab's website.
///
/// What this contract cannot do: a root can never be changed, replaced or
/// removed, by anyone. It holds no money and has no way to receive any.
contract SealRegistry {
    struct Seal {
        uint64 sealedAt; // block time of the write, in seconds
        uint32 count; // forecasts in the batch
        string name; // the lab's name for the batch, e.g. "live-2026-11-22"
    }

    /// @notice The only address allowed to add roots.
    address public lab;
    /// @notice An address the lab has offered the role to; it must accept.
    address public pendingLab;

    mapping(bytes32 root => Seal) private _seals;
    /// @notice Every root, in the order it was written.
    bytes32[] public roots;

    event Sealed(bytes32 indexed root, string name, uint32 count, uint64 sealedAt);
    event LabOffered(address indexed to);
    event LabChanged(address indexed from, address indexed to);

    error NotLab();
    error AlreadySealed();
    error EmptyBatch();
    error NotOffered();

    constructor() {
        lab = msg.sender;
        emit LabChanged(address(0), msg.sender);
    }

    /// @notice Write a batch fingerprint. Each root can be written once.
    function seal(bytes32 root, uint32 count, string calldata name) external {
        if (msg.sender != lab) revert NotLab();
        if (count == 0) revert EmptyBatch();
        if (_seals[root].sealedAt != 0) revert AlreadySealed();
        _seals[root] = Seal(uint64(block.timestamp), count, name);
        roots.push(root);
        emit Sealed(root, name, count, uint64(block.timestamp));
    }

    /// @notice When a root was written, how many forecasts it covers and its
    /// name. `sealedAt` is zero for a root that was never written.
    function sealOf(bytes32 root) external view returns (uint64 sealedAt, uint32 count, string memory name) {
        Seal storage s = _seals[root];
        return (s.sealedAt, s.count, s.name);
    }

    /// @notice How many roots have been written.
    function rootCount() external view returns (uint256) {
        return roots.length;
    }

    /// @notice Check one forecast against a root.
    /// @param root  The batch fingerprint.
    /// @param leaf  SHA-256 of the forecast's exact text.
    /// @param index The forecast's position in the batch, from zero.
    /// @param proof The sibling hashes from the forecast up to the root.
    /// @return sealedAt The time the root was written here if the forecast
    /// belongs to it, and zero if it does not or the root is unknown.
    function proves(bytes32 root, bytes32 leaf, uint256 index, bytes32[] calldata proof)
        public
        view
        returns (uint64 sealedAt)
    {
        Seal storage s = _seals[root];
        if (s.sealedAt == 0 || index >= s.count || proof.length != _depth(s.count)) return 0;
        bytes32 node = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            node = index & 1 == 0 ? sha256(abi.encodePacked(node, proof[i])) : sha256(abi.encodePacked(proof[i], node));
            index >>= 1;
        }
        return node == root ? s.sealedAt : 0;
    }

    /// @notice The same check, starting from the forecast's text instead of
    /// its hash, so a caller can read the probability it is relying on.
    function provesText(bytes32 root, string calldata text, uint256 index, bytes32[] calldata proof)
        external
        view
        returns (uint64 sealedAt)
    {
        return proves(root, sha256(bytes(text)), index, proof);
    }

    /// @notice Offer the lab role to a new address, for example a new key.
    /// Nothing changes until that address accepts.
    function offerLab(address to) external {
        if (msg.sender != lab) revert NotLab();
        pendingLab = to;
        emit LabOffered(to);
    }

    /// @notice Accept the lab role.
    function acceptLab() external {
        if (msg.sender != pendingLab) revert NotOffered();
        emit LabChanged(lab, msg.sender);
        lab = msg.sender;
        pendingLab = address(0);
    }

    // Levels between the leaves and the root of a pairwise tree in which an
    // odd node at the end of a level is paired with itself.
    function _depth(uint256 count) private pure returns (uint256 depth) {
        while (count > 1) {
            count = (count + 1) >> 1;
            depth++;
        }
    }
}
