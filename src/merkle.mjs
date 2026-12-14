// The proof that one forecast belongs to a sealed batch, in the form the seal
// registry contract takes (contracts/src/SealRegistry.sol). Runs
// in the site's worker and in Node: hashes only, nothing from the file system.
const unhex = (s) => Uint8Array.from(s.match(/../g), (b) => parseInt(b, 16));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const pair = (a, b) => {
  const both = new Uint8Array(64);
  both.set(a);
  both.set(b, 32);
  return sha256(both);
};

// Sibling hashes from the leaf at `index` up to the root. The tree is the one
// src/seal.mjs builds: pairwise SHA-256, an odd node paired with itself.
export async function merkleProof(leavesHex, index) {
  let level = leavesHex.map(unhex);
  let i = index;
  const proof = [];
  while (level.length > 1) {
    proof.push(hex(level[i ^ 1] ?? level[i]));
    const next = [];
    for (let j = 0; j < level.length; j += 2) next.push(await pair(level[j], level[j + 1] ?? level[j]));
    level = next;
    i >>= 1;
  }
  return { proof, root: hex(level[0]) };
}

export const PROVES = "proves(bytes32 root, bytes32 leaf, uint256 index, bytes32[] proof) returns (uint64 sealedAt)";

// Everything a contract or an agent needs to check one forecast against the
// registry. `chain` is the site's record of what was written (data.js), and
// `sealed(name)` returns a sealed file. Null when the forecast is not part of
// a batch on chain, for example a report made on request.
export async function chainProof(chain, names, leaf, sealed) {
  if (!chain || !leaf) return null;
  for (const name of names) {
    const written = chain.seals[name];
    if (!written) continue;
    const file = await sealed(name);
    const index = file?.forecasts?.findIndex((f) => f.leaf === leaf) ?? -1;
    if (index < 0) continue;
    const { proof, root } = await merkleProof(file.forecasts.map((f) => f.leaf), index);
    if (root !== file.root) continue;
    const f = file.forecasts[index];
    return {
      chain: chain.chain,
      chainId: chain.chainId,
      contract: chain.address,
      function: PROVES,
      root: `0x${root}`,
      leaf: `0x${leaf}`,
      index,
      proof: proof.map((p) => `0x${p}`),
      text: JSON.stringify({ nct: f.nct, method: f.method, probability: f.probability, model: f.model, madeAt: f.madeAt }),
      writtenToChain: written.at,
      transaction: `${chain.explorer}/tx/${written.tx}`,
      // The same root, leaf, index and proof work on every chain the
      // registry is on; only the contract and the time written differ.
      alsoOn: (chain.also ?? [])
        .filter((c) => c.seals[name])
        .map((c) => ({ chain: c.chain, chainId: c.chainId, contract: c.address, writtenToChain: c.seals[name].at, transaction: `${c.explorer}/tx/${c.seals[name].tx}` })),
      note: "Call the function with root, leaf, index and proof. It returns the time the fingerprint was written to the contract, or zero if the forecast is not in it. provesText takes the text in place of the leaf and hashes it for you. The same inputs work on each chain listed under alsoOn. The Bitcoin timestamp, not this contract, is the proof of when the batch was first sealed.",
    };
  }
  return null;
}
