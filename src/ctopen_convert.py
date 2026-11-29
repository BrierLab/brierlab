# Turns CT Open's question files into one plain row per question, in the same
# shape for every set: past rounds with answers and the open round without.
# Standard library only. The pickles are read with a loader that refuses any
# class, so a file can only ever yield plain data.
#   python3 -I src/ctopen_convert.py
import ast, io, json, os, pickle, re, sys

DIR = "data/ctopen"

class DataOnly(pickle.Unpickler):
    def find_class(self, module, name):
        raise pickle.UnpicklingError("classes are not allowed: %s.%s" % (module, name))

def load_pickles(paths):
    out = {}
    for p in paths:
        with open(p, "rb") as f:
            try:
                while True:
                    out.update(DataOnly(f).load())
            except EOFError:
                pass
    return out

SUP = re.compile(r"^(?:[abc]\)\s*)?The study arm (.+) has achieved statistically significant improvements over the study arm (.+) with respect to this specific endpoint\.$", re.S)
WORSE = re.compile(r"^(?:[abc]\)\s*)?Study Arm (.+) is statistically significantly worse than Study Arm (.+)\.$", re.S)

def endpoint_fields(e):
    # Past rounds give the endpoint as a Python literal; some carry the posted
    # result inside it. Only the wording a forecaster sees beforehand is kept.
    if isinstance(e, str):
        e = ast.literal_eval(e)
    kind = (e.get("outcome_type") or e.get("outcomeType") or e.get("type") or "").lower()
    kind = "primary" if kind.startswith("primary") else "secondary" if kind.startswith("secondary") else "other" if kind else ""
    return {
        "measure": e.get("measure") or e.get("title") or "",
        "description": e.get("description") or "",
        "timeFrame": e.get("timeFrame") or "",
        "kind": kind,
    }

def row(nct, endpoint, options, arms, title=""):
    opts = [re.sub(r"^[abc]\)\s*", "", o) for o in options]
    r = {"nct": nct, "title": title, "endpoint": endpoint_fields(endpoint), "arms": [
        {"label": a.get("label", ""), "type": a.get("type", ""), "description": a.get("description", ""),
         "interventions": [{"type": i.get("type", ""), "name": i.get("name", "")} for i in a.get("interventions", [])]}
        for a in (arms or [])]}
    if len(opts) == 3:
        m = WORSE.match(opts[0])
        r["cat"] = "comparative"
        r["worse_in_a"], r["better_in_a"] = (m.group(1), m.group(2)) if m else ("", "")
    else:
        m = SUP.match(opts[0])
        if m:
            r["cat"] = "superiority"
            r["treatment"], r["comparator"] = m.group(1), m.group(2)
        else:
            r["cat"] = "endpoint"
            r["any_arm"] = opts[0].startswith("At least one arm")
    return r

def past(name, paths):
    d = load_pickles(paths)
    n = 0
    with open(f"{DIR}/rows-{name}.jsonl", "w") as out:
        for (nct, key), v in d.items():
            e = endpoint_fields(v["endpoint"])
            if not e["kind"]:
                e["kind"] = endpoint_fields(key)["kind"]
            for i, q in enumerate(v["question_list_of_lists"]):
                r = row(nct, e, q, v.get("arms"), v.get("brief_title", ""))
                r["endpoint"] = e
                r["answer"] = q.index(v["answer_list_of_lists"][i])
                r["id"] = json.dumps([nct, key, i])
                out.write(json.dumps(r) + "\n")
                n += 1
    print(name, n)

def open_round(name):
    q = json.load(open(f"{DIR}/{name}/questions.json"))
    with open(f"{DIR}/rows-{name}.jsonl", "w") as out:
        for k, v in q.items():
            r = row(v["nctid"], v["outcome_measure"], v["question_options"], v.get("arms_info"))
            r["id"] = k
            r["options"] = len(v["question_options"])
            out.write(json.dumps(r) + "\n")
    print(name, len(q))

past("train", [f"{DIR}/datasets/Train_2025_part{i}.pickle" for i in (1, 2, 3)])
past("winter2025", [f"{DIR}/datasets/Winter_2025.pickle"])
past("summer2025", [f"{DIR}/datasets/Summer_2025.pickle"])
if os.path.exists(f"{DIR}/datasets/Summer_2026.pickle"):
    past("summer2026", [f"{DIR}/datasets/Summer_2026.pickle"])
for name in sorted(os.listdir(DIR)):
    if os.path.exists(f"{DIR}/{name}/questions.json"):
        open_round(name)
