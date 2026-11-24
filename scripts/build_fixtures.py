"""Build local dev fixtures from the round-5 research samples.

Usage (from F:\\zhihus3\\app):  python -I scripts/build_fixtures.py ../research/story_samples_05.json data/fixtures.json

Output is for local development / prompt evaluation only. It contains Zhihu
content excerpts, so data/ is git-ignored and must not be deployed.
"""
import json
import sys
from pathlib import Path
from collections import defaultdict

QUERY_TYPES_USED_LIVE = {2, 3}  # "X 经历 记忆", "关于X 你有什么难忘的事"


def main(src: str, dst: str) -> None:
    data = json.loads(Path(src).read_text(encoding="utf-8"))
    by_object = defaultdict(list)
    for s in data["samples"]:
        if s["experiment"] != "main":
            continue
        qtypes = {v.get("query_type") for v in s.get("variants", [])}
        variants = s.get("variants") or []
        # longest returned text version
        texts = [v.get("ContentText") or "" for v in variants] + [s.get("original_text") or ""]
        text = max(texts, key=len)
        by_object[s["object"]].append(
            {
                "id": s["canonical_url"],
                "url": s["url"],
                "title": (s.get("title") or "").removesuffix(" - 知乎"),
                "text": text,
                "author": "" if s.get("author_name_empty") else (s.get("author") or ""),
                "avatar": "",
                "votes": s.get("vote_up_count") if isinstance(s.get("vote_up_count"), int) else 0,
                "comments": s.get("comment_count") if isinstance(s.get("comment_count"), int) else 0,
                "contentType": s.get("content_type") or "",
                "editTime": int(s["published_timestamp"]) if str(s.get("published_timestamp") or "").isdigit() else 0,
                "live": bool(qtypes & QUERY_TYPES_USED_LIVE),
                "label": {
                    "usable": bool(s["usable_story"]),
                    "type": s.get("narrative_type"),
                    "role": s.get("object_role"),
                    "quote": s.get("selected_quote") or None,
                },
            }
        )
    out = {
        "note": "DEV ONLY. Derived from research/story_samples_05.json. Do not deploy or publish.",
        "objects": {k: v for k, v in sorted(by_object.items())},
    }
    path = Path(dst)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    total = sum(len(v) for v in by_object.values())
    usable = sum(1 for v in by_object.values() for c in v if c["label"]["usable"])
    live = sum(1 for v in by_object.values() for c in v if c["live"])
    print(f"objects={len(by_object)} candidates={total} usable={usable} live_query_candidates={live}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
