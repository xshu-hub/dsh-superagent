# AI 用户画像与记忆管理界面对照

2026-12-02 核查。DSH Market 中文浏览页的「记忆」分类标有 587 个条目。在同一批目录数据中，用「面板、可视化、dashboard、审阅、设置页、Web UI、记忆管理」匹配简介，得到 123 个候选。这个数字表示文字命中，不能据此认定每个插件都有可操作的前端。以下分别注明依据来自组件、截图、作者说明或数据模型。本次没有在本地安装这些参考插件。[市场分类](https://dshmarket.com/zh/browse/#memory)

## 同一宿主的记忆插件

| 项目 | 用户能看什么、能改什么 | 和 Superagent 的关系 |
| --- | --- | --- |
| [dsh-memoir 的面板源码](https://github.com/Qinling-Melon-Farmers/dsh-memoir/blob/d12e514/src/client/panel.tsx) | 全局和项目记忆、搜索、单条元数据；来源支持会话 ID 和回合号，并可交给宿主打开。 | 项目范围和「返回当时对话」都与本次需求直接对应。 |
| [dsh-memory-manager 的客户端](https://github.com/MoonlitDropOfBlood/dsh-memory-manager/blob/c3c76d5/client.js) | 设置内按项目分组和筛选；正文查看、编辑表单各有组件。作者还记录了并发修改提示、版本快照和回收站。 | 同名项目、同时编辑和忘记后的语义，都是用户可以在界面上验证的行为。Superagent 的忘记会清除关联依据。 |
| [dsh-hermes-memory 的面板截图和说明](https://github.com/isheng-eqi/dsh-hermes-memory/tree/6987dbd) | DSH 原生双库面板，可编辑条目、查看待审修改，用户可以批准或丢弃后台建议。 | 区分了稳定记录、模型的提议和人工修改。它按用户／智能体划分，和 Superagent 的个人／项目范围不同。 |
| [EduWork 的 dsh-memory](https://github.com/ECNU/EduWork/tree/main/packages/dsh-memory) | 个性化设置与管理弹窗，能搜索、编辑、保留、删除、遗忘且阻止自动重新记住，支持限时撤销与来源引用。 | 「删除这一条」和「以后不要再记」有不同后果，操作文字应由本项目真正支持的语义决定。 |
| [dsh-persona-memory](https://github.com/ifenc/dsh-persona-memory) | 可编辑人物卡条目、权重、单卡资料库、记忆和日记。 | 这类“画像”主要描述用户想让助手扮演的人格；Superagent 管的是用户自己的协作偏好。 |
| [dsh-memory-brain-plugin](https://github.com/1DAdidi/dsh-memory-brain-plugin) | 通过节点与集群浏览，另有检索、编辑和统计面板。 | 节点关系是它的主要浏览对象。Superagent 单条记录的可验证对象是适用条件、用户原话、来源会话。 |
| [MemSearch 的 DSH 集成](https://github.com/zilliztech/memsearch/tree/main/plugins/dsh) | Dock 面板支持查看候选、进入审核、安装从记忆提炼出的技能。 | 有实际 Web UI，管理对象是技能候选；不能当作逐条纠正用户画像的直接先例。 |
| [Obsidian Memory 客户端](https://github.com/detongz/dsh-client-ui-obsidian-memory) | 作者说明侧栏展示静态工具参考，主要读写工作由工具和 Obsidian 完成。 | “注册了侧栏”本身不足以证明用户能在页面编辑或追溯记忆。 |

## 通用智能体与跨助手记忆系统

| 项目 | 可核实的设计 | 对比边界 |
| --- | --- | --- |
| [Hermes Agent 记忆机制](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory/) 和 [社区 Hermes WebUI](https://github.com/nesquena/hermes-webui#panels) | Hermes 用限长的 USER.md 与 MEMORY.md 分别维护用户特征和智能体笔记；社区 WebUI 支持在页面上直接编辑两个文件。 | 文件级管理容易理解，按某条规则核对来源消息是另一个问题。WebUI 与核心项目的作者不同。 |
| [OpenClaw Control UI](https://github.com/openclaw/docs/blob/main/docs/web/control-ui/feature-reference.md) | Memory 页按当前智能体限定范围；启用 memory-wiki 后，可浏览导入的对话、综合结论、注释来源和待解问题。 | 选中的智能体不等于当前项目。来源追踪是可选插件的能力。 |
| [LibreChat Memories](https://www.librechat.ai/docs/features/memory) 和 [记忆行源码](https://github.com/LibreChat-AI/LibreChat/blob/main/client/src/components/SidePanel/Memories/MemoryCard.tsx) | 支持按键、内容与智能体过滤，每行同时展示内容、智能体标记和日期，可以就地发起编辑或删除。 | 单条事实是基本管理单位，直接服务于「它知道我什么」。 |
| [Open WebUI Personalization](https://github.com/open-webui/open-webui/blob/main/src/lib/components/chat/Settings/Personalization.svelte) | 选择一条记忆进入编辑；删除确认保留当前记忆的内容供核对。 | 可验证用户实际改动的是哪一条。 |
| [Mem0 OpenMemory 已归档的管理表](https://github.com/mem0ai/openmemory/blob/main/openmemory-archive/ui/app/memories/components/MemoryTable.tsx) | 每条显示记忆正文、类别、来源应用和创建日期，行内有编辑、暂停和删除。 | 可作多客户端共同写记忆的历史案例；来源应用标签的粒度比原始消息粗。 |
| [Letta memory blocks](https://docs.letta.com/guides/agents/memory-blocks/) | 通过具名的持久块表达上下文，并可在智能体间共享某个块。 | 这里核实的是数据模型；不能据此声称其管理前端已经公开，或支持逐条消息取证。 |

## 对比结果

与当前需求最接近的流程分别出现在 dsh-memoir（按项目找回来源回合）、dsh-memory-manager（按工作区管理和纠错）、dsh-hermes-memory（用户可检查模型记录了什么）。Hermes、OpenClaw、LibreChat 展示了三种不同的作用范围：用户资料、智能体工作区、共享或智能体专属记录。把这几类范围都叫“记忆”会掩盖差别。

当两条记录的内容相似时，能否说清属于哪个项目、谁记录了它，以及哪句话支持它，比界面中的条目总数更能检验这项功能。上面记录的是可核实的交互和边界，最终的布局与视觉由 Gemini 独立选择。