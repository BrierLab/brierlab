// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SealRegistry} from "../src/SealRegistry.sol";

// A caller that is not the lab.
contract Stranger {
    function seal(SealRegistry r, bytes32 root) external {
        r.seal(root, 1, "x");
    }

    function offer(SealRegistry r) external {
        r.offerLab(address(this));
    }

    function accept(SealRegistry r) external {
        r.acceptLab();
    }
}

// No test library: each test reverts on failure, which is all the runner needs.
contract SealRegistryTest {
    SealRegistry r;
    Stranger stranger;

    function setUp() public {
        r = new SealRegistry();
        stranger = new Stranger();
    }

    function h(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(a, b));
    }

    function leaf(uint256 i) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("forecast ", i));
    }

    // Five leaves: the fifth is paired with itself twice on the way up.
    function tree5() internal pure returns (bytes32 root, bytes32[5] memory l, bytes32 ab, bytes32 cd, bytes32 ee) {
        for (uint256 i = 0; i < 5; i++) l[i] = leaf(i);
        ab = h(l[0], l[1]);
        cd = h(l[2], l[3]);
        ee = h(l[4], l[4]);
        root = h(h(ab, cd), h(ee, ee));
    }

    function testSealRecordsTimeCountAndName() public {
        (bytes32 root,,,,) = tree5();
        r.seal(root, 5, "batch-a");
        (uint64 at, uint32 count, string memory name) = r.sealOf(root);
        require(at == block.timestamp && count == 5, "seal fields");
        require(keccak256(bytes(name)) == keccak256("batch-a"), "name");
        require(r.rootCount() == 1 && r.roots(0) == root, "list");
    }

    function testUnknownRootReadsZero() public view {
        (uint64 at,,) = r.sealOf(bytes32(uint256(1)));
        require(at == 0, "unknown root");
    }

    function testRootCannotBeWrittenTwice() public {
        r.seal(bytes32(uint256(7)), 1, "a");
        try r.seal(bytes32(uint256(7)), 2, "b") {
            revert("second write went through");
        } catch (bytes memory e) {
            require(bytes4(e) == SealRegistry.AlreadySealed.selector, "wrong error");
        }
    }

    function testEmptyBatchRefused() public {
        try r.seal(bytes32(uint256(7)), 0, "a") {
            revert("empty batch accepted");
        } catch (bytes memory e) {
            require(bytes4(e) == SealRegistry.EmptyBatch.selector, "wrong error");
        }
    }

    function testStrangerCannotSeal() public {
        try stranger.seal(r, bytes32(uint256(9))) {
            revert("stranger sealed");
        } catch (bytes memory e) {
            require(bytes4(e) == SealRegistry.NotLab.selector, "wrong error");
        }
    }

    function testEveryLeafProves() public {
        (bytes32 root, bytes32[5] memory l, bytes32 ab, bytes32 cd, bytes32 ee) = tree5();
        r.seal(root, 5, "batch-a");
        bytes32 left = h(ab, cd);
        bytes32 right = h(ee, ee);
        bytes32[] memory p = new bytes32[](3);
        (p[0], p[1], p[2]) = (l[1], cd, right);
        require(r.proves(root, l[0], 0, p) == block.timestamp, "leaf 0");
        (p[0], p[1], p[2]) = (l[0], cd, right);
        require(r.proves(root, l[1], 1, p) == block.timestamp, "leaf 1");
        (p[0], p[1], p[2]) = (l[3], ab, right);
        require(r.proves(root, l[2], 2, p) == block.timestamp, "leaf 2");
        (p[0], p[1], p[2]) = (l[2], ab, right);
        require(r.proves(root, l[3], 3, p) == block.timestamp, "leaf 3");
        (p[0], p[1], p[2]) = (l[4], ee, left);
        require(r.proves(root, l[4], 4, p) == block.timestamp, "leaf 4");
    }

    function testWrongLeafIndexOrProofFails() public {
        (bytes32 root, bytes32[5] memory l,, bytes32 cd, bytes32 ee) = tree5();
        r.seal(root, 5, "batch-a");
        bytes32 right = h(ee, ee);
        bytes32[] memory p = new bytes32[](3);
        (p[0], p[1], p[2]) = (l[1], cd, right);
        require(r.proves(root, l[2], 0, p) == 0, "wrong leaf");
        require(r.proves(root, l[0], 1, p) == 0, "wrong index");
        p[1] = bytes32(0);
        require(r.proves(root, l[0], 0, p) == 0, "wrong proof");
        require(r.proves(bytes32(uint256(5)), l[0], 0, p) == 0, "unknown root");
    }

    // The self-paired copy of the last leaf is not a sixth forecast.
    function testIndexPastTheBatchFails() public {
        (bytes32 root, bytes32[5] memory l, bytes32 ab, bytes32 cd, bytes32 ee) = tree5();
        r.seal(root, 5, "batch-a");
        bytes32[] memory p = new bytes32[](3);
        (p[0], p[1], p[2]) = (l[4], ee, h(ab, cd));
        require(r.proves(root, l[4], 5, p) == 0, "index 5 of 5");
    }

    // A hash from inside the tree cannot pass as a forecast with a short proof.
    function testInnerNodeIsNotALeaf() public {
        (bytes32 root,, bytes32 ab, bytes32 cd, bytes32 ee) = tree5();
        r.seal(root, 5, "batch-a");
        bytes32[] memory p = new bytes32[](2);
        (p[0], p[1]) = (cd, h(ee, ee));
        require(r.proves(root, ab, 0, p) == 0, "inner node");
    }

    function testSingleForecastBatch() public {
        bytes32 only = leaf(0);
        r.seal(only, 1, "one");
        require(r.proves(only, only, 0, new bytes32[](0)) == block.timestamp, "single");
    }

    function testProvesTextHashesTheText() public {
        string memory text = '{"nct":"NCT00000000","method":"live","probability":0.5}';
        bytes32 only = sha256(bytes(text));
        r.seal(only, 1, "one");
        require(r.provesText(only, text, 0, new bytes32[](0)) == block.timestamp, "text");
        require(r.provesText(only, "other", 0, new bytes32[](0)) == 0, "other text");
    }

    function testLabHandover() public {
        try stranger.offer(r) {
            revert("stranger offered");
        } catch {}
        try stranger.accept(r) {
            revert("accepted without an offer");
        } catch (bytes memory e) {
            require(bytes4(e) == SealRegistry.NotOffered.selector, "wrong error");
        }
        r.offerLab(address(stranger));
        require(r.lab() == address(this), "changed before accept");
        stranger.accept(r);
        require(r.lab() == address(stranger) && r.pendingLab() == address(0), "handover");
        try r.seal(bytes32(uint256(3)), 1, "a") {
            revert("old lab sealed");
        } catch {}
        stranger.seal(r, bytes32(uint256(3)));
    }

    function testCannotReceiveMoney() public {
        (bool ok,) = address(r).call{value: 0}(hex"");
        require(!ok, "accepted a plain call");
    }
}
