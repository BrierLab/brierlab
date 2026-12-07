// Write the batch fingerprints to the seal registry contract on Elysium, so a
// contract or an agent on that chain can check a forecast without this site.
// The Bitcoin timestamp stays the proof of when a batch was sealed; the
// contract adds a copy that other contracts can read.
//
//   node src/chainseal.mjs deploy            deploy contracts/src/SealRegistry.sol
//   node src/chainseal.mjs push              write every fingerprint not yet on chain
//   node src/chainseal.mjs status            compare the chain with data/sealed
//   node src/chainseal.mjs proof <seal> <nct> [method]
//                                            the inputs to proves() for one forecast
//
// Needs Foundry (forge, cast) on the PATH or in ~/.foundry/bin. Reads the
// chain through CHAIN_RPC or ~/.config/readout/rpc_url, and signs with the
// key in CHAIN_KEY_FILE or ~/.config/readout/deployer_key. What was written
// is recorded in data/onchain.json (ONCHAIN_FILE overrides, for rehearsals).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { leafText } from "./record.mjs";

export const CHAIN_ID = 99901;
const EXPLORER = "https://elysium.kinetiq.xyz";
const RECORD = process.env.ONCHAIN_FILE ?? "data/onchain.json";
const sha256 = (data) => createHash("sha256").update(data).digest();

// The sibling hashes from one leaf up to the root, for the tree src/seal.mjs
// builds: pairwise SHA-256, an odd node at the end of a level paired with
// itself.
export function merkleProof(leaves, index) {
  const proof = [];
  let level = leaves;
  let i = index;
  while (level.length > 1) {
    proof.push(level[i ^ 1] ?? level[i]);
    const next = [];
    for (let j = 0; j < level.length; j += 2) next.push(sha256(Buffer.concat([level[j], level[j + 1] ?? level[j]])));
    level = next;
    i >>= 1;
  }
  return { proof, root: level[0] };
}

// The same fold the contract does, used to check a proof before printing it.
export function foldProof(leaf, index, proof) {
  let node = leaf;
  for (const sibling of proof) {
    node = sha256(index & 1 ? Buffer.concat([sibling, node]) : Buffer.concat([node, sibling]));
    index >>= 1;
  }
  return node;
}

// Every sealed batch: its name, fingerprint and forecast count. A batch still
// in its holders-first window keeps its sealed file under data/held.
export function sealList() {
  const out = [];
  for (const file of readdirSync("data/sealed").filter((f) => f.endsWith(".root")).sort()) {
    const name = file.slice(0, -5);
    const root = readFileSync(`data/sealed/${file}`).toString("hex");
    const tag = name.match(/-(ml|baseline)$/)?.[1];
    const base = tag ? name.slice(0, -tag.length - 1) : name;
    const path = [`data/sealed/${name}.json`, `data/held/${base}/seal${tag ? `-${tag}` : ""}.json`].find(existsSync);
    if (!path) throw new Error(`no sealed file found for ${name}`);
    const seal = JSON.parse(readFileSync(path, "utf8"));
    if (seal.root !== root) throw new Error(`${name}: the sealed file and the .root file disagree`);
    out.push({ name, root, count: seal.count });
  }
  return out;
}

const readRecord = () => (existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : null);
const saveRecord = (r) => writeFileSync(RECORD, JSON.stringify(r, null, 1) + "\n");

function tools() {
  const env = { ...process.env, PATH: `${process.env.PATH}:${homedir()}/.foundry/bin` };
  const rpc = process.env.CHAIN_RPC ?? readFileSync(`${homedir()}/.config/readout/rpc_url`, "utf8").trim();
  const run = (bin, args, opts = {}) => execFileSync(bin, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  const cast = (...args) => run("cast", [...args, "--rpc-url", rpc]);
  const chain = Number(cast("chain-id"));
  if (chain !== CHAIN_ID) throw new Error(`the endpoint answers for chain ${chain}, not Elysium (${CHAIN_ID})`);
  return { run, cast, rpc };
}

function key() {
  const path = process.env.CHAIN_KEY_FILE ?? `${homedir()}/.config/readout/deployer_key`;
  if (!existsSync(path)) throw new Error(`no signing key at ${path}`);
  return readFileSync(path, "utf8").trim();
}

const receipt = (cast, tx) => JSON.parse(cast("receipt", tx, "--json"));
const blockTime = (cast, block) => new Date(Number(cast("block", String(Number(block)), "-f", "timestamp")) * 1000).toISOString();

function deploy() {
  if (readRecord()) throw new Error(`${RECORD} already names a contract; it is never replaced`);
  const { run, cast, rpc } = tools();
  const out = JSON.parse(
    run("forge", ["create", "src/SealRegistry.sol:SealRegistry", "--broadcast", "--json", "--rpc-url", rpc, "--private-key", key()], { cwd: "contracts" }),
  );
  const address = out.deployedTo.toLowerCase();
  const r = receipt(cast, out.transactionHash);
  if (r.status !== "0x1") throw new Error("the deployment transaction failed");
  const record = {
    chainId: CHAIN_ID,
    chain: "Elysium",
    explorer: EXPLORER,
    address,
    lab: out.deployer.toLowerCase(),
    deployTx: out.transactionHash,
    deployedAt: blockTime(cast, r.blockNumber),
    seals: {},
  };
  saveRecord(record);
  console.log(`deployed at ${address}, transaction ${out.transactionHash}`);
}

// What the contract holds for one root: [seconds, count, name].
function sealOf(cast, address, root) {
  const [at, count, name] = cast("call", address, "sealOf(bytes32)(uint64,uint32,string)", `0x${root}`).split("\n");
  return { at: Number(at.split(" ")[0]), count: Number(count.split(" ")[0]), name: name.replace(/^"|"$/g, "") };
}

function push() {
  const record = readRecord();
  if (!record) throw new Error("deploy first");
  const { cast } = tools();
  for (const s of sealList()) {
    const have = sealOf(cast, record.address, s.root);
    if (!have.at) {
      const out = JSON.parse(cast("send", record.address, "seal(bytes32,uint32,string)", `0x${s.root}`, String(s.count), s.name, "--json", "--private-key", key()));
      if (out.status !== "0x1") throw new Error(`${s.name}: the transaction failed`);
      record.seals[s.name] = { root: s.root, count: s.count, tx: out.transactionHash, at: blockTime(cast, out.blockNumber) };
      saveRecord(record);
      console.log(`${s.name}: written, transaction ${out.transactionHash}`);
    } else if (!record.seals[s.name]) {
      throw new Error(`${s.name} is on chain but not in ${RECORD}`);
    } else {
      console.log(`${s.name}: already on chain`);
    }
  }
  status();
}

function status() {
  const record = readRecord();
  if (!record) return console.log("no contract deployed");
  const { cast } = tools();
  let ok = true;
  for (const s of sealList()) {
    const have = sealOf(cast, record.address, s.root);
    const good = have.at && have.count === s.count && have.name === s.name;
    ok &&= Boolean(good);
    console.log(`${good ? "on chain" : have.at ? "MISMATCH" : "missing "}  ${s.name}  ${s.root.slice(0, 12)}…  ${have.at ? new Date(have.at * 1000).toISOString() : ""}`);
  }
  console.log(`contract ${record.address}, ${cast("call", record.address, "rootCount()(uint256)")} roots, lab ${cast("call", record.address, "lab()(address)")}`);
  if (!ok) process.exitCode = 1;
}

function proof(name, nct, method) {
  const seal = JSON.parse(readFileSync(`data/sealed/${name}.json`, "utf8"));
  const index = seal.forecasts.findIndex((f) => f.nct === nct && (!method || f.method === method));
  if (index < 0) throw new Error(`${nct} is not in ${name}`);
  const f = seal.forecasts[index];
  const text = leafText(f);
  const leaf = sha256(text);
  if (leaf.toString("hex") !== f.leaf) throw new Error("the forecast's text does not hash to its recorded leaf");
  const { proof, root } = merkleProof(seal.forecasts.map((x) => Buffer.from(x.leaf, "hex")), index);
  if (root.toString("hex") !== seal.root || !foldProof(leaf, index, proof).equals(root)) throw new Error("the proof does not reach the root");
  console.log(JSON.stringify({ contract: readRecord()?.address ?? null, root: `0x${seal.root}`, text, leaf: `0x${f.leaf}`, index, proof: proof.map((p) => `0x${p.toString("hex")}`) }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  const run = { deploy, push, status, proof: () => proof(...args) }[cmd];
  if (!run) {
    console.error("usage: node src/chainseal.mjs deploy | push | status | proof <seal> <nct> [method]");
    process.exit(1);
  }
  try {
    run();
  } catch (e) {
    // A failed command's message repeats its arguments; never print the key.
    console.error(String(e.stderr || e.message).replace(/--private-key\s+\S+/g, "--private-key [hidden]"));
    process.exit(1);
  }
}
