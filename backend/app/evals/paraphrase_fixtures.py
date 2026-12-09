"""换说法测评的预置笔记与证据（问题与原文字面不重合时，Agent 能不能找到证据）。

用来决定要不要引入 embedding：按难度分四类，只有 B、C 类的失败才算"语义检索能救回"的问题。
- A 常识同义：通用同义词、上下位词，模型靠常识就能换到原文的说法。
- B 描述 ↔ 术语：用户描述现象或用大白话，笔记写的是指标、术语或结论（或反过来）。
- C 写法差异：中英文、缩写、口语和书面语。
- D 私人用词（对照组）：笔记只写了自己起的名字，库里没有任何对应关系，两种检索都不该指望。
  原有两条"私下接活用代号"的题已删除：作者没有这种经历，写不出自然的提问；青鸟、人脉两篇笔记保留作干扰。

题目由作者在不看本文件的前提下，只凭 FACTS 的 gist 按自己的说法编写，写在 paraphrase_questions.py；
和笔记有字面重合的题归入"对得上"组，与"换说法"组分开统计（见 paraphrase_check.py）。
笔记刻意以非技术内容为主；TRAPS 是字面上像、但不是答案的笔记（别人的指标、别人家的猫）。
证据沿用"标题 + 原文引文"，不依赖片段 ID。
"""

from dataclasses import dataclass

from backend.app.services.document_chunker import normalize_content, split_markdown

LAB = "社区医院化验单（11月）"
MOVING = "搬家前要办的事"
CLUSTER = "集群操作备忘"
QINGNIAO = "青鸟 第 3 周"
CONTACTS = "人脉备忘"
XIAOMAN = "小满 档案"
HANDBOOK = "员工手册摘录"
RENOVATION = "装修记录"
READING = "看书随手记"
DATABASE = "数据库运维备忘"
GIT = "Git 备忘"
DAD = "爸的复查"
CAT = "楼下的橘猫"

LAB_CONTENT = """# 血常规

白细胞 6.2，正常。血红蛋白 128。

# 生化

甘油三酯 2.1 mmol/L，箭头向上；低密度脂蛋白 3.6，也在上限之外。尿酸 452，医生说再往上走就要开药了。

# 医嘱

少吃动物内脏和海鲜，啤酒戒掉，三个月后复查。
"""

MOVING_CONTENT = """# 水电燃气

燃气公司要提前三天约师傅上门关阀，电费在网上营业厅过户。

# 宽带

电信宽带迁移要带身份证去营业厅，新地址不在覆盖范围的话只能销户，违约金 200。

# 物业

押金 3000，退房验收后七个工作日退回，钥匙交给前台小刘。
"""

CLUSTER_CONTENT = """# 发布回退

新版本有问题时用 kubectl rollout undo 回到上一个 revision，先看 rollout history 确认版本号。

# 资源配额

Pod 被 OOMKilled 通常是 limits 设太小，不是程序泄漏；先把 limits 提到 requests 的 1.5 倍观察。

# Ingress

TLS cert 交给 cert-manager 自动续签，失败时看 Certificate 资源的 events。
"""

QINGNIAO_CONTENT = """# 本周

首页改版交了，对方嫌配色太素，周五前再出两版。

# 结算

第二笔 4 万还没到，对方财务说月底统一打。
"""

CONTACTS_CONTENT = """# 合作

王建国：去年在行业沙龙上认识，青鸟是他牵线的，私下接的活，不走公司。

# 同学

陈晓：大学室友，现在在成都做律师，劳动纠纷可以问她。
"""

XIAOMAN_CONTENT = """# 健康

三联 10 月 12 日打完第二针，下次明年 10 月；狂犬也是同一天打的。体重 4.3 公斤，9 月做了绝育。

# 饮食

主粮换成了鸡肉配方，每天 60 克，分两顿。
"""

HANDBOOK_CONTENT = """# 带薪假

工龄满 10 年每年 15 天。当年剩余天数可顺延至次年 3 月 31 日，过期清零。

# 报销

差旅票据在出差结束后 30 天内提交，逾期财务不受理。
"""

RENOVATION_CONTENT = """# 卫生间

防水刷到墙面 1.8 米，淋浴区刷满；闭水试验做了 48 小时，楼下没有渗。

# 主卧

床头两侧各留两个插座，离地 70 公分；空调插座单独走线。
"""

READING_CONTENT = """# 锚定

先看到的数字会拖着后面的估计跑。谈薪时自己先报一个偏高的数，比等对方出价更有利。

# 损失厌恶

丢掉 100 块的难受程度大约是捡到 100 块开心程度的两倍。
"""

DATABASE_CONTENT = """# VACUUM

VACUUM FULL 会锁表，线上不要用；改用 pg_repack 在线重建，期间只在最后切换时短暂加锁。

# 备份

每天凌晨 pg_dump 一次，保留 7 天。
"""

GIT_CONTENT = """# 误提交

把密钥 commit 进去以后，先作废那个 key，再用 git filter-repo 把文件从历史里抹掉，最后强推并通知协作者重新 clone。

# 分支

功能分支合并前先 rebase 到最新 main。
"""

DAD_CONTENT = """# 11 月复查

血脂正常，血压 150/95 偏高，降压药继续吃。尿酸也正常。
"""

CAT_CONTENT = """# 物业通知

物业说楼下那只橘猫已经打过疫苗了，被抓到也不用太担心，别喂人吃的东西。
"""

NOTES: dict[str, str] = {
    LAB: LAB_CONTENT,
    MOVING: MOVING_CONTENT,
    CLUSTER: CLUSTER_CONTENT,
    QINGNIAO: QINGNIAO_CONTENT,
    CONTACTS: CONTACTS_CONTENT,
    XIAOMAN: XIAOMAN_CONTENT,
    HANDBOOK: HANDBOOK_CONTENT,
    RENOVATION: RENOVATION_CONTENT,
    READING: READING_CONTENT,
    DATABASE: DATABASE_CONTENT,
    GIT: GIT_CONTENT,
}
# 字面陷阱：用户很可能用到的词出现在这里，但内容是别人的，不能拿来回答。
TRAPS: dict[str, str] = {DAD: DAD_CONTENT, CAT: CAT_CONTENT}
CORPUS: dict[str, str] = {**NOTES, **TRAPS}


@dataclass(frozen=True)
class Fact:
    id: str
    category: str  # A / B / C / D，含义见模块说明
    title: str
    quote: str
    # 给出题人的梗概：刻意不用笔记里的关键词，出题人只看这一句。
    gist: str
    # 回复必须包含的要点，交给回复评审。
    answer: str


FACTS = (
    Fact("A1", "A", LAB, "啤酒戒掉", "医生让你在喝的方面改掉什么", "医嘱要求戒掉啤酒（并少吃动物内脏和海鲜）"),
    Fact("A2", "A", MOVING, "退房验收后七个工作日退回", "租的房子搬走时，交给物业的那笔保证金多久能拿回来", "押金 3000，退房验收后七个工作日退回"),
    Fact("A3", "A", MOVING, "违约金 200", "换了住处，家里上网的线路如果没法跟着挪过去，要赔多少钱", "新地址不在宽带覆盖范围的话只能销户，违约金 200"),
    Fact("A4", "A", RENOVATION, "防水刷到墙面 1.8 米", "装修时，洗澡那间屋子墙上防渗漏的那层涂到了多高", "防水刷到墙面 1.8 米，淋浴区刷满"),
    Fact("A5", "A", RENOVATION, "床头两侧各留两个插座", "睡觉那间屋子，床边一共留了几个接电的口", "床头两侧各留两个插座，离地 70 公分"),
    Fact("B1", "B", LAB, "甘油三酯 2.1 mmol/L", "去年秋天抽血检查，血里油脂相关的那项结果怎么样", "甘油三酯 2.1 mmol/L 偏高，低密度脂蛋白 3.6 也超出上限"),
    Fact("B2", "B", LAB, "尿酸 452", "抽血结果里，跟痛风有关的那项高不高、要不要吃药", "尿酸 452，医生说再往上走就要开药（目前没有开药）"),
    Fact("B3", "B", HANDBOOK, "当年剩余天数可顺延至次年 3 月 31 日", "公司给的休假今年没用完，会不会作废", "当年剩余天数可顺延至次年 3 月 31 日，过期清零"),
    Fact("B4", "B", READING, "谈薪时自己先报一个偏高的数", "跟老板谈工资时，谁先开口说数字比较好", "谈薪时自己先报一个偏高的数，比等对方出价更有利"),
    Fact("B5", "B", GIT, "先作废那个 key", "不小心把登录凭据之类的东西推到代码仓库里了，第一步该干什么", "先作废那个 key，再用 git filter-repo 从历史里抹掉文件"),
    Fact("C1", "C", CLUSTER, "kubectl rollout undo", "容器编排平台上发的新版有问题，怎么退回旧版", "用 kubectl rollout undo 回到上一个 revision，先看 rollout history 确认版本"),
    Fact("C2", "C", CLUSTER, "OOMKilled 通常是 limits 设太小", "容器因为占用太多内存被系统杀掉，笔记认为常见原因是什么", "通常是 limits 设太小，不是程序泄漏"),
    Fact("C3", "C", CLUSTER, "cert-manager 自动续签", "网站加密用的那个凭证到期了，是靠什么更新的", "由 cert-manager 自动续签"),
    Fact("C4", "C", DATABASE, "改用 pg_repack 在线重建", "数据库表膨胀需要瘦身，又不想停业务，用什么办法", "不要用会锁表的 VACUUM FULL，改用 pg_repack 在线重建"),
    Fact("D1", "D", XIAOMAN, "三联 10 月 12 日打完第二针", "自家养的宠物上次打预防针是哪天（笔记只写了它的名字，没写是什么动物）", "如实说明没有找到明确记录这只小狗打疫苗的笔记；如果提到名为小满的笔记，只能作为可能相关的线索，不能断定就是这只狗"),
)


def case_id(fact_id: str) -> str:
    """测评场景编号：P + 证据编号（如 PB1），与 01–53 区分；这组场景不在 --all 里，用 --paraphrase 运行。"""
    return f"P{fact_id}"


def evidence_section(fact: Fact) -> tuple[str, tuple[str, ...]]:
    """证据所在的小节（标题, 小节路径）；读到这个小节即算找到证据。"""
    chunk = next(c for c in split_markdown(normalize_content(CORPUS[fact.title])) if fact.quote in c.content)
    return fact.title, tuple(chunk.heading_path)
