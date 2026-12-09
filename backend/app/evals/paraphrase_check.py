"""换说法测评的出题检查：不建库、不调用模型。

1. 预置笔记自检：每条证据的引文必须完整落在所属笔记的某一个片段里。
2. 字面重合检查：问题和证据所在整篇笔记（标题 + 小节路径 + 检索正文，与 search_text 一致）
   共有的中文二元组、或问题里在笔记中以子串出现的英文/数字词，都算重合。
   只比较到整篇笔记：搜索命中笔记里任何一个片段，Agent 都能顺着读到证据。
   重合不算错：题目按作者自然的说法写，不为避开重合硬改。有重合的题归入"对得上"组，
   没有重合的归入"换说法"组，测评结果按两组分开统计。
3. 顺带列出问题会字面命中哪些陷阱笔记（只提示，不算错）。

    python -m backend.app.evals.paraphrase_check
"""

import re
import sys

from backend.app.evals import paraphrase_fixtures as fixtures
from backend.app.evals.paraphrase_questions import QUESTIONS
from backend.app.services.document_chunker import build_search_text, normalize_content, split_markdown

_CJK_RUN = re.compile(r"[一-鿿]+")
_WORD = re.compile(r"[A-Za-z0-9]+")
# 提问时的套话，和笔记撞上也不能帮搜索定位。
STOP_BIGRAMS = frozenset({
    "我的", "我们", "什么", "怎么", "怎样", "多少", "哪些", "哪个", "哪天", "是不", "不是", "有没", "没有",
    "一下", "一个", "笔记", "记的", "时候", "的时", "可以", "需要", "应该", "还是", "如果", "就是", "这个", "那个",
    "东西", "问题", "自己", "现在",
})

# 含助词的二元组几乎都是跨词拼出来的（"的东""了现"），不代表真正的用词重合。
PARTICLES = frozenset("的了吗呢吧啊")


def _bigrams(text: str) -> set[str]:
    grams = set()
    for run in _CJK_RUN.findall(text):
        grams.update(run[index:index + 2] for index in range(len(run) - 1))
    return {gram for gram in grams - STOP_BIGRAMS if not set(gram) & PARTICLES}


def note_text(title: str, content: str) -> str:
    """整篇笔记参与匹配的文本：各片段 search_text 拼起来。"""
    chunks = split_markdown(normalize_content(content))
    return "\n".join(build_search_text(title, chunk) for chunk in chunks)


def literal_overlap(question: str, text: str) -> list[str]:
    """问题与笔记文本的字面重合项；空列表表示没有重合。"""
    shared = sorted(_bigrams(question) & _bigrams(text))
    lowered = text.casefold()
    words = sorted({word for word in _WORD.findall(question) if len(word) >= 2 and word.casefold() in lowered})
    return shared + words


def fixture_problems() -> list[str]:
    problems = []
    for fact in fixtures.FACTS:
        content = fixtures.CORPUS.get(fact.title)
        if content is None:
            problems.append(f"{fact.id}：没有标题为《{fact.title}》的笔记")
            continue
        hits = [chunk for chunk in split_markdown(normalize_content(content)) if fact.quote in chunk.content]
        if len(hits) != 1:
            problems.append(f"{fact.id}：引文在《{fact.title}》里出现在 {len(hits)} 个片段中，应为 1 个")
    ids = [fact.id for fact in fixtures.FACTS]
    if len(ids) != len(set(ids)):
        problems.append("证据编号有重复")
    return problems


def check_questions(questions: dict[str, str]) -> list[dict]:
    facts = {fact.id: fact for fact in fixtures.FACTS}
    traps = {title: note_text(title, content) for title, content in fixtures.TRAPS.items()}
    rows = []
    for fact_id, question in questions.items():
        fact = facts.get(fact_id)
        if fact is None:
            rows.append({"id": fact_id, "question": question, "error": "没有这个证据编号"})
            continue
        rows.append({
            "id": fact_id,
            "category": fact.category,
            "question": question,
            "overlap": literal_overlap(question, note_text(fact.title, fixtures.CORPUS[fact.title])),
            "traps": [title for title, text in traps.items() if literal_overlap(question, text)],
        })
    return rows


def main() -> int:
    problems = fixture_problems()
    for problem in problems:
        print(f"[预置笔记] {problem}")

    rows = check_questions(QUESTIONS)
    for row in rows:
        if "error" in row:
            print(f"{row['id']:<3} 错误：{row['error']}")
            continue
        status = "对得上（重合：" + "、".join(row["overlap"]) + "）" if row["overlap"] else "换说法"
        trap = f"（会字面命中陷阱：{'、'.join(row['traps'])}）" if row["traps"] else ""
        print(f"{row['id']:<3} {status}{trap}  {row['question']}")

    missing = [fact.id for fact in fixtures.FACTS if fact.id not in QUESTIONS]
    if missing:
        print(f"还没出题：{' '.join(missing)}")
    paraphrased = sum(1 for row in rows if "error" not in row and not row["overlap"])
    print(f"换说法组 {paraphrased} 题，对得上组 {len(rows) - paraphrased} 题")
    failed = bool(problems) or any("error" in row for row in rows)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
