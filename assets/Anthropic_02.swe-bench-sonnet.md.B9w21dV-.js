import{_ as s,o as a,c as e,aO as p}from"./chunks/framework.CaDkr8lr.js";const m=JSON.parse('{"title":"借助 Claude 3.5 Sonnet 提升 SWE-bench Verified 的标准","description":"","frontmatter":{"title":"借助 Claude 3.5 Sonnet 提升 SWE-bench Verified 的标准","date":"2025-01-06T08:00:00.000Z","published":"2025-01-06T00:00:00.000Z","categories":["Anthropic"],"source":"https://www.anthropic.com/engineering/swe-bench-sonnet","sourceTitle":"Raising the bar on SWE-bench Verified with Claude 3.5 Sonnet","sourceSlug":"swe-bench-sonnet","permalink":"/pages/ea3a22","tags":["Anthropic","原文","评测","Benchmarks","Coding","Agents","Tool use","Claude Sonnet"]},"headers":[],"relativePath":"Anthropic/02.swe-bench-sonnet.md","filePath":"Anthropic/02.swe-bench-sonnet.md","lastUpdated":1798701190000}'),l={name:"Anthropic/02.swe-bench-sonnet.md"};function i(r,n,t,c,o,u){return a(),e("div",null,[...n[0]||(n[0]=[p(`<h1 id="借助-claude-3-5-sonnet-提升-swe-bench-verified-的标准" tabindex="-1">借助 Claude 3.5 Sonnet 提升 SWE-bench Verified 的标准 <a class="header-anchor" href="#借助-claude-3-5-sonnet-提升-swe-bench-verified-的标准" aria-label="Permalink to &quot;借助 Claude 3.5 Sonnet 提升 SWE-bench Verified 的标准&quot;">​</a></h1><blockquote><p>本文译自 Anthropic 工程博客《Raising the bar on SWE-bench Verified with Claude 3.5 Sonnet》：<a href="https://www.anthropic.com/engineering/swe-bench-sonnet" target="_blank" rel="noreferrer">https://www.anthropic.com/engineering/swe-bench-sonnet</a> 原文版权归 Anthropic 所有，译文仅供学习交流，如有出入以原文为准。</p></blockquote><p><a href="https://www.swebench.com/" target="_blank" rel="noreferrer">SWE-bench</a> 是一个 AI 评测基准，用于评估模型完成真实世界软件工程任务的能力。具体来说，它测试模型如何解决来自流行开源 Python 仓库的 GitHub issue。对于基准中的每个任务，AI 模型会获得一个已配置好的 Python 环境，以及该仓库在该 issue 被解决之前的检出副本（checkout，即本地工作副本）。随后，模型需要理解、修改并测试代码，然后提交它提出的解决方案。</p><p>每个解决方案都会依据关闭原始 GitHub issue 的那个 pull request 中的真实单元测试进行评分。这测试的是 AI 模型能否实现与该 PR 原人类作者相同的功能。</p><p>SWE-bench 并非孤立地评估 AI 模型，而是评估整个“智能体（agent）”系统。在此语境下，“智能体”指的是 AI 模型与其周围软件脚手架（scaffolding）的组合。该脚手架负责生成送入模型的提示词、解析模型输出以采取行动，并管理交互循环——将模型上一步行动的结果纳入其下一步提示词。即使使用相同的底层 AI 模型，智能体在 SWE-bench 上的表现也可能因这套脚手架而有显著差异。</p><p>评估大语言模型编码能力的基准还有很多，但 SWE-bench 之所以越来越受欢迎，原因有以下几点：</p><ol><li>它使用来自实际项目的真实工程任务，而非竞赛或面试风格的题目；</li><li>它尚未饱和——仍有很大的改进空间。目前还没有模型在 SWE-bench Verified 上突破 50% 的完成率（不过截至撰写本文时，更新后的 Claude 3.5 Sonnet 已达到 49%）；</li><li>它衡量的是完整的“智能体”，而非孤立的模型。开源开发者和初创公司已成功通过优化脚手架，在相同模型上大幅提升性能。</li></ol><p>请注意，原始 SWE-bench 数据集包含一些任务，若没有 GitHub issue 之外的额外上下文（例如要返回的具体错误消息），这些任务无法解决。<a href="https://openai.com/index/introducing-swe-bench-verified/" target="_blank" rel="noreferrer">SWE-bench-Verified</a> 是 SWE-bench 的一个包含 500 道题的子集，已经过人工审核以确保其可解，因此能最清晰地衡量编码智能体的性能。本文中我们提到的基准就是指它。</p><h2 id="达到最先进水平" tabindex="-1">达到最先进水平 <a class="header-anchor" href="#达到最先进水平" aria-label="Permalink to &quot;达到最先进水平&quot;">​</a></h2><h3 id="工具使用智能体" tabindex="-1">工具使用智能体 <a class="header-anchor" href="#工具使用智能体" aria-label="Permalink to &quot;工具使用智能体&quot;">​</a></h3><p>在为更新后的 Claude 3.5 Sonnet 打造优化智能体脚手架（agent scaffold）时，我们的设计理念是尽可能把控制权交给语言模型本身，并让脚手架保持最小化。该智能体有一个提示词、一个用于执行 bash 命令的 Bash 工具，以及一个用于查看和编辑文件与目录的编辑工具（Edit Tool）。我们会持续采样，直到模型决定任务完成，或超出其 200k 上下文长度。这种脚手架让模型自行判断如何推进问题，而不是被硬编码到某种特定模式或工作流中。</p><p>提示词为模型勾勒了一种建议的方法，但并不过长，对于这项任务也不算过于详细。模型可以自由选择如何在步骤之间推进，而不是受限于严格且离散的转换。如果你对 token 不敏感，明确鼓励模型生成长回复会有所帮助。</p><p>以下代码展示了我们智能体脚手架中的提示词：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>&lt;uploaded_files&gt;</span></span>
<span class="line"><span>{location}</span></span>
<span class="line"><span>&lt;/uploaded_files&gt;</span></span>
<span class="line"><span>我已将 Python 代码仓库上传到目录 {location} 中（不在 /tmp/inputs 下）。请考虑以下 PR 描述：</span></span>
<span class="line"><span></span></span>
<span class="line"><span>&lt;pr_description&gt;</span></span>
<span class="line"><span>{pr_description}</span></span>
<span class="line"><span>&lt;/pr_description&gt;</span></span>
<span class="line"><span></span></span>
<span class="line"><span>你能帮我实现仓库所需的更改，以满足 &lt;pr_description&gt; 中指定的要求吗？</span></span>
<span class="line"><span>&lt;pr_description&gt; 中描述的所有测试文件更改我都已经处理好了。这意味着你完全不需要修改测试逻辑或任何测试！</span></span>
<span class="line"><span></span></span>
<span class="line"><span>你的任务是对 {location} 目录中的非测试文件做最小改动，确保满足 &lt;pr_description&gt;。</span></span>
<span class="line"><span></span></span>
<span class="line"><span>按以下步骤解决该问题：</span></span>
<span class="line"><span>1. 第一步，最好先探索仓库，熟悉其结构。</span></span>
<span class="line"><span>2. 创建一个脚本以复现错误，并使用 BashTool 通过 \`python &lt;filename.py&gt;\` 执行它，以确认错误。</span></span>
<span class="line"><span>3. 编辑仓库源代码以解决问题。</span></span>
<span class="line"><span>4. 重新运行你的复现脚本，确认错误已修复！</span></span>
<span class="line"><span>5. 考虑边界情况，确保你的修复也能处理它们。</span></span>
<span class="line"><span></span></span>
<span class="line"><span>你的思考应当详尽，所以即使很长也没关系。</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br></div></div><p>模型的第一个工具用于执行 Bash 命令。其 schema 很简单，只接收要在环境中运行的命令。不过，工具的描述承载着更大的分量。它包含给模型的更详细指令，涉及转义输入、无法访问互联网，以及如何在后台运行命令。</p><p>接下来，我们展示 Bash 工具的规范：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>{</span></span>
<span class="line"><span>   &quot;name&quot;: &quot;bash&quot;,</span></span>
<span class="line"><span>   &quot;description&quot;: &quot;Run commands in a bash shell\\n</span></span>
<span class="line"><span>* When invoking this tool, the contents of the \\&quot;command\\&quot; parameter does NOT need to be XML-escaped.\\n</span></span>
<span class="line"><span>* You don&#39;t have access to the internet via this tool.\\n</span></span>
<span class="line"><span>* You do have access to a mirror of common linux and python packages via apt and pip.\\n</span></span>
<span class="line"><span>* State is persistent across command calls and discussions with the user.\\n</span></span>
<span class="line"><span>* To inspect a particular line range of a file, e.g. lines 10-25, try &#39;sed -n 10,25p /path/to/the/file&#39;.\\n</span></span>
<span class="line"><span>* Please avoid commands that may produce a very large amount of output.\\n</span></span>
<span class="line"><span>* Please run long lived commands in the background, e.g. &#39;sleep 10 &amp;&#39; or start a server in the background.&quot;,</span></span>
<span class="line"><span>   &quot;input_schema&quot;: {</span></span>
<span class="line"><span>       &quot;type&quot;: &quot;object&quot;,</span></span>
<span class="line"><span>       &quot;properties&quot;: {</span></span>
<span class="line"><span>           &quot;command&quot;: {</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;,</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;The bash command to run.&quot;</span></span>
<span class="line"><span>           }</span></span>
<span class="line"><span>       },</span></span>
<span class="line"><span>       &quot;required&quot;: [&quot;command&quot;]</span></span>
<span class="line"><span>   }</span></span>
<span class="line"><span>}</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br></div></div><p>模型的第二个工具（Edit Tool）要复杂得多，包含了模型查看、创建和编辑文件所需的一切。同样，我们的工具描述中为模型提供了关于如何使用该工具的详细信息。</p><p>我们在各类智能体任务中，为这些工具的描述和规范投入了大量精力。我们通过测试来发现模型可能误解规范的任何地方，或使用工具时可能遇到的陷阱，然后修改描述以预先规避这些问题。我们认为，为模型设计工具接口应当投入多得多的注意力，就像为人类设计工具接口时投入大量注意力一样。</p><p>以下代码展示了我们的 Edit Tool 的描述：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>{</span></span>
<span class="line"><span>   &quot;name&quot;: &quot;str_replace_editor&quot;,</span></span>
<span class="line"><span>   &quot;description&quot;: &quot;Custom editing tool for viewing, creating and editing files\\n</span></span>
<span class="line"><span>* State is persistent across command calls and discussions with the user\\n</span></span>
<span class="line"><span>* If \`path\` is a file, \`view\` displays the result of applying \`cat -n\`. If \`path\` is a directory, \`view\` lists non-hidden files and directories up to 2 levels deep\\n</span></span>
<span class="line"><span>* The \`create\` command cannot be used if the specified \`path\` already exists as a file\\n</span></span>
<span class="line"><span>* If a \`command\` generates a long output, it will be truncated and marked with \`&lt;response clipped&gt;\` \\n</span></span>
<span class="line"><span>* The \`undo_edit\` command will revert the last edit made to the file at \`path\`\\n</span></span>
<span class="line"><span>\\n</span></span>
<span class="line"><span>Notes for using the \`str_replace\` command:\\n</span></span>
<span class="line"><span>* The \`old_str\` parameter should match EXACTLY one or more consecutive lines from the original file. Be mindful of whitespaces!\\n</span></span>
<span class="line"><span>* If the \`old_str\` parameter is not unique in the file, the replacement will not be performed. Make sure to include enough context in \`old_str\` to make it unique\\n</span></span>
<span class="line"><span>* The \`new_str\` parameter should contain the edited lines that should replace the \`old_str\`&quot;,</span></span>
<span class="line"><span>...</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br></div></div><p>我们提升性能的一种做法是让工具“防错”。例如，当智能体（agent）移出根目录后，模型有时会把相对文件路径弄错。为防止这种情况，我们干脆让该工具始终要求使用绝对路径。</p><p>我们尝试了多种为现有文件指定编辑内容的不同策略，其中可靠性最高的是字符串替换：模型指定 <code>old_str</code>，并用 <code>new_str</code> 在给定文件中替换它。只有当 <code>old_str</code> 恰好匹配一处时才会执行替换。如果匹配数多于或少于一处，模型会看到相应的错误信息，以便重试。</p><p>我们的编辑工具（Edit Tool）的规格如下所示：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>...</span></span>
<span class="line"><span>   &quot;input_schema&quot;: {</span></span>
<span class="line"><span>       &quot;type&quot;: &quot;object&quot;,</span></span>
<span class="line"><span>       &quot;properties&quot;: {</span></span>
<span class="line"><span>           &quot;command&quot;: {</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;,</span></span>
<span class="line"><span>               &quot;enum&quot;: [&quot;view&quot;, &quot;create&quot;, &quot;str_replace&quot;, &quot;insert&quot;, &quot;undo_edit&quot;],</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;The commands to run. Allowed options are: \`view\`, \`create\`, \`str_replace\`, \`insert\`, \`undo_edit\`.&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;file_text&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Required parameter of \`create\` command, with the content of the file to be created.&quot;,</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;insert_line&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Required parameter of \`insert\` command. The \`new_str\` will be inserted AFTER the line \`insert_line\` of \`path\`.&quot;,</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;integer&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;new_str&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Required parameter of \`str_replace\` command containing the new string. Required parameter of \`insert\` command containing the string to insert.&quot;,</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;old_str&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Required parameter of \`str_replace\` command containing the string in \`path\` to replace.&quot;,</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;path&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Absolute path to file or directory, e.g. \`/repo/file.py\` or \`/repo\`.&quot;,</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;string&quot;</span></span>
<span class="line"><span>           },</span></span>
<span class="line"><span>           &quot;view_range&quot;: {</span></span>
<span class="line"><span>               &quot;description&quot;: &quot;Optional parameter of \`view\` command when \`path\` points to a file. If none is given, the full file is shown. If provided, the file will be shown in the indicated line number range, e.g. [11, 12] will show lines 11 and 12. Indexing at 1 to start. Setting \`[start_line, -1]\` shows all lines from \`start_line\` to the end of the file.&quot;,</span></span>
<span class="line"><span>               &quot;items&quot;: {</span></span>
<span class="line"><span>                   &quot;type&quot;: &quot;integer&quot;</span></span>
<span class="line"><span>               },</span></span>
<span class="line"><span>               &quot;type&quot;: &quot;array&quot;</span></span>
<span class="line"><span>           }</span></span>
<span class="line"><span>       },</span></span>
<span class="line"><span>       &quot;required&quot;: [&quot;command&quot;, &quot;path&quot;]</span></span>
<span class="line"><span>   }</span></span>
<span class="line"><span>}</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br><span class="line-number">23</span><br><span class="line-number">24</span><br><span class="line-number">25</span><br><span class="line-number">26</span><br><span class="line-number">27</span><br><span class="line-number">28</span><br><span class="line-number">29</span><br><span class="line-number">30</span><br><span class="line-number">31</span><br><span class="line-number">32</span><br><span class="line-number">33</span><br><span class="line-number">34</span><br><span class="line-number">35</span><br><span class="line-number">36</span><br><span class="line-number">37</span><br><span class="line-number">38</span><br><span class="line-number">39</span><br><span class="line-number">40</span><br></div></div><h2 id="结果" tabindex="-1">结果 <a class="header-anchor" href="#结果" aria-label="Permalink to &quot;结果&quot;">​</a></h2><p>总体而言，升级后的 Claude 3.5 Sonnet 在推理、编程和数学能力上均优于我们此前的模型，以及<a href="https://solverai.com/" target="_blank" rel="noreferrer">此前的最先进</a>模型。它还展现出更强的智能体能力：工具和脚手架有助于将这些提升后的能力发挥到最佳效果。</p><p>模型</p><p><strong>Claude 3.5 Sonnet (new)</strong></p><p>此前 SOTA</p><p>Claude 3.5 Sonnet (old)</p><p>Claude 3 Opus</p><p>SWE-bench Verified 得分</p><p>49%</p><p>45%</p><p>33%</p><p>22%</p><p><em>我们部分模型在 SWE-bench Verified 上的得分，均使用此智能体脚手架。</em></p><h2 id="智能体行为示例" tabindex="-1">智能体行为示例 <a class="header-anchor" href="#智能体行为示例" aria-label="Permalink to &quot;智能体行为示例&quot;">​</a></h2><p>在运行基准测试时，我们以 <a href="https://swe-agent.com/" target="_blank" rel="noreferrer">SWE-Agent</a> 框架作为智能体代码的基础。在下面的日志中，我们将智能体的文本输出、工具调用和工具响应分别呈现为 THOUGHT、ACTION 和 OBSERVATION，尽管我们并未约束模型必须遵循固定的顺序。</p><p>下面的代码块将展示 Sonnet 3.5 解决一个 SWE-bench 问题的典型过程。</p><p>在第一个代码块中，你可以看到提供给模型的初始提示的一部分，其中 <code>{pr_description}</code> 已填入某个 SWE-bench 任务的真实值。重要的是，该任务包含复现问题的步骤，这为模型提供了一个有价值的调查起点。</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>&lt;uploaded_files&gt;</span></span>
<span class="line"><span>/repo</span></span>
<span class="line"><span>&lt;/uploaded_files&gt;</span></span>
<span class="line"><span>I&#39;ve uploaded a python code repository in the directory /repo (not in /tmp/inputs). Consider the following PR description:</span></span>
<span class="line"><span></span></span>
<span class="line"><span>&lt;pr_description&gt;</span></span>
<span class="line"><span>linear_model.RidgeClassifierCV&#39;s Parameter store_cv_values issue</span></span>
<span class="line"><span>#### Description</span></span>
<span class="line"><span>Parameter store_cv_values error on sklearn.linear_model.RidgeClassifierCV</span></span>
<span class="line"><span></span></span>
<span class="line"><span>#### Steps/Code to Reproduce</span></span>
<span class="line"><span>import numpy as np</span></span>
<span class="line"><span>from sklearn import linear_model as lm</span></span>
<span class="line"><span></span></span>
<span class="line"><span>#test database</span></span>
<span class="line"><span>n = 100</span></span>
<span class="line"><span>x = np.random.randn(n, 30)</span></span>
<span class="line"><span>y = np.random.normal(size = n)</span></span>
<span class="line"><span></span></span>
<span class="line"><span>rr = lm.RidgeClassifierCV(alphas = np.arange(0.1, 1000, 0.1), normalize = True, </span></span>
<span class="line"><span>                                         store_cv_values = True).fit(x, y)</span></span>
<span class="line"><span></span></span>
<span class="line"><span>#### Expected Results</span></span>
<span class="line"><span>Expected to get the usual ridge regression model output, keeping the cross validation predictions as attribute.</span></span>
<span class="line"><span></span></span>
<span class="line"><span>#### Actual Results</span></span>
<span class="line"><span>TypeError: __init__() got an unexpected keyword argument &#39;store_cv_values&#39;</span></span>
<span class="line"><span></span></span>
<span class="line"><span>lm.RidgeClassifierCV actually has no parameter store_cv_values, even though some attributes depends on it.</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br><span class="line-number">23</span><br><span class="line-number">24</span><br><span class="line-number">25</span><br><span class="line-number">26</span><br><span class="line-number">27</span><br><span class="line-number">28</span><br><span class="line-number">29</span><br></div></div><p>模型作出响应，首先使用 Edit Tool 查看仓库结构。你可以在 THOUGHT 和 ACTION 下看到模型的文本输出和工具调用参数，并在 OBSERVATION 下看到工具的部分输出：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>THOUGHT:</span></span>
<span class="line"><span>I&#39;ll help you implement the changes to satisfy the PR description. Let&#39;s follow the steps you outlined.</span></span>
<span class="line"><span></span></span>
<span class="line"><span>1. First, let&#39;s explore the repo structure:</span></span>
<span class="line"><span>ACTION (str_replace_editor):</span></span>
<span class="line"><span>command:</span></span>
<span class="line"><span>view</span></span>
<span class="line"><span></span></span>
<span class="line"><span>path:</span></span>
<span class="line"><span>/repo</span></span>
<span class="line"><span></span></span>
<span class="line"><span>OBSERVATION:</span></span>
<span class="line"><span>Here&#39;s the files and directories up to 2 levels deep in /repo, excluding hidden items:</span></span>
<span class="line"><span>/repo</span></span>
<span class="line"><span>/repo/PULL_REQUEST_TEMPLATE.md</span></span>
<span class="line"><span>/repo/ISSUE_TEMPLATE.md</span></span>
<span class="line"><span>/repo/sklearn</span></span>
<span class="line"><span>/repo/sklearn/decomposition</span></span>
<span class="line"><span>/repo/sklearn/kernel_ridge.py</span></span>
<span class="line"><span>/repo/sklearn/model_selection</span></span>
<span class="line"><span>/repo/sklearn/covariance</span></span>
<span class="line"><span>/repo/sklearn/cluster</span></span>
<span class="line"><span>/repo/sklearn/base.py</span></span>
<span class="line"><span>/repo/sklearn/dummy.py</span></span>
<span class="line"><span>/repo/sklearn/naive_bayes.py</span></span>
<span class="line"><span>...</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br><span class="line-number">23</span><br><span class="line-number">24</span><br><span class="line-number">25</span><br><span class="line-number">26</span><br></div></div><p>现在，模型对仓库结构有了更清晰的理解，于是使用编辑工具（Edit Tool）创建一个新脚本，用来复现该问题并验证自己的修复：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>THOUGHT:</span></span>
<span class="line"><span>Based on the repository structure, we&#39;ll need to modify the Ridge Classifier in the \`sklearn/linear_model\` directory.</span></span>
<span class="line"><span></span></span>
<span class="line"><span>Let&#39;s create a script to reproduce the error:</span></span>
<span class="line"><span>ACTION (str_replace_editor):</span></span>
<span class="line"><span>command:</span></span>
<span class="line"><span>create</span></span>
<span class="line"><span></span></span>
<span class="line"><span>path:</span></span>
<span class="line"><span>/repo/reproduce_error.py</span></span>
<span class="line"><span></span></span>
<span class="line"><span>file_text:</span></span>
<span class="line"><span>import numpy as np</span></span>
<span class="line"><span>from sklearn import linear_model as lm</span></span>
<span class="line"><span></span></span>
<span class="line"><span>#test database</span></span>
<span class="line"><span>n = 100</span></span>
<span class="line"><span>x = np.random.randn(n, 30)</span></span>
<span class="line"><span>y = np.random.normal(size = n)</span></span>
<span class="line"><span></span></span>
<span class="line"><span>rr = lm.RidgeClassifierCV(alphas=np.arange(0.1, 1000, 0.1), normalize=True, </span></span>
<span class="line"><span>                         store_cv_values=True).fit(x, y)</span></span>
<span class="line"><span></span></span>
<span class="line"><span>OBSERVATION:</span></span>
<span class="line"><span>File created successfully at: /repo/reproduce_error.py</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br><span class="line-number">23</span><br><span class="line-number">24</span><br><span class="line-number">25</span><br></div></div><p>随后，模型使用 Bash 工具执行自己编写的脚本，成功复现了任务中的问题：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>THOUGHT:</span></span>
<span class="line"><span>Let&#39;s verify that we can reproduce the error:</span></span>
<span class="line"><span>ACTION (bash):</span></span>
<span class="line"><span>command:</span></span>
<span class="line"><span>python3 /repo/reproduce_error.py</span></span>
<span class="line"><span></span></span>
<span class="line"><span>OBSERVATION:</span></span>
<span class="line"><span>Traceback (most recent call last):</span></span>
<span class="line"><span>  File &quot;/repo/reproduce_error.py&quot;, line 10, in &lt;module&gt;</span></span>
<span class="line"><span>    store_cv_values=True).fit(x, y)</span></span>
<span class="line"><span>TypeError: __init__() got an unexpected keyword argument &#39;store_cv_values&#39;</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br></div></div><p>此后，模型使用编辑工具修改仓库中的源代码，并重新运行脚本，以验证这一修改是否解决了问题：</p><div class="language-plaintext vp-adaptive-theme line-numbers-mode"><button title="Copy Code" class="copy"></button><span class="lang">plaintext</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>THOUGHT:</span></span>
<span class="line"><span>The error is reproducible. Looking at the code, I can see that the issue is that while the \`RidgeClassifierCV\` class inherits from \`_BaseRidgeCV\`, it fails to pass the \`store_cv_values\` parameter from its constructor through to the base class constructor.</span></span>
<span class="line"><span></span></span>
<span class="line"><span>Let&#39;s fix this:</span></span>
<span class="line"><span>ACTION (str_replace_editor):</span></span>
<span class="line"><span>command:</span></span>
<span class="line"><span>str_replace</span></span>
<span class="line"><span></span></span>
<span class="line"><span>path:</span></span>
<span class="line"><span>/repo/sklearn/linear_model/ridge.py</span></span>
<span class="line"><span></span></span>
<span class="line"><span>old_str:</span></span>
<span class="line"><span>    def __init__(self, alphas=(0.1, 1.0, 10.0), fit_intercept=True,</span></span>
<span class="line"><span>                 normalize=False, scoring=None, cv=None, class_weight=None):</span></span>
<span class="line"><span>        super(RidgeClassifierCV, self).__init__(</span></span>
<span class="line"><span>            alphas=alphas, fit_intercept=fit_intercept, normalize=normalize,</span></span>
<span class="line"><span>            scoring=scoring, cv=cv)</span></span>
<span class="line"><span>        self.class_weight = class_weight</span></span>
<span class="line"><span></span></span>
<span class="line"><span>new_str:</span></span>
<span class="line"><span>    def __init__(self, alphas=(0.1, 1.0, 10.0), fit_intercept=True,</span></span>
<span class="line"><span>                 normalize=False, scoring=None, cv=None, class_weight=None,</span></span>
<span class="line"><span>                 store_cv_values=False):</span></span>
<span class="line"><span>        super(RidgeClassifierCV, self).__init__(</span></span>
<span class="line"><span>            alphas=alphas, fit_intercept=fit_intercept, normalize=normalize,</span></span>
<span class="line"><span>            scoring=scoring, cv=cv, store_cv_values=store_cv_values)</span></span>
<span class="line"><span>        self.class_weight = class_weight</span></span></code></pre><div class="line-numbers-wrapper" aria-hidden="true"><span class="line-number">1</span><br><span class="line-number">2</span><br><span class="line-number">3</span><br><span class="line-number">4</span><br><span class="line-number">5</span><br><span class="line-number">6</span><br><span class="line-number">7</span><br><span class="line-number">8</span><br><span class="line-number">9</span><br><span class="line-number">10</span><br><span class="line-number">11</span><br><span class="line-number">12</span><br><span class="line-number">13</span><br><span class="line-number">14</span><br><span class="line-number">15</span><br><span class="line-number">16</span><br><span class="line-number">17</span><br><span class="line-number">18</span><br><span class="line-number">19</span><br><span class="line-number">20</span><br><span class="line-number">21</span><br><span class="line-number">22</span><br><span class="line-number">23</span><br><span class="line-number">24</span><br><span class="line-number">25</span><br><span class="line-number">26</span><br><span class="line-number">27</span><br></div></div><p>在这个具体示例中，模型工作了 12 步之后才判定自己已准备好提交。随后任务的测试成功运行，验证了模型的解决方案确实解决了该问题。有些任务在模型提交解决方案之前需要超过 100 轮；而在另一些任务中，模型会持续尝试，直到耗尽上下文。</p><p>对比更新后的 Claude 3.5 Sonnet 与旧模型的尝试记录可以发现，更新后的 3.5 Sonnet 自我纠正更为频繁。它还展现出尝试多种不同解决方案的能力，而不是卡在同一个错误上反复重犯。</p><h2 id="挑战" tabindex="-1">挑战 <a class="header-anchor" href="#挑战" aria-label="Permalink to &quot;挑战&quot;">​</a></h2><p>SWE-bench Verified 是一个强大的评测，但它的运行也比简单的单轮评测更为复杂。以下是我们在使用它时遇到的一些挑战——其他 AI 开发者可能也会遇到。</p><ol><li><strong>时长与高昂的令牌成本。</strong> 上述示例来自一个在 12 步内成功完成的案例。然而，许多成功的运行需要模型进行数百次交互才能解决，且消耗超过 10 万个令牌。更新后的 Claude 3.5 Sonnet 非常坚韧：只要有足够的时间，它通常能找到解决问题的方法，但这可能成本高昂；</li><li><strong>评分。</strong> 在检查失败的任务时，我们发现了模型行为正确，但存在环境设置问题，或安装补丁被应用两次的问题的情况。解决这些系统性问题对于准确了解 AI 智能体的性能至关重要。</li><li><strong>隐藏测试。</strong> 由于模型无法看到用于评分的测试，它常常在任务实际失败时“认为”自己已经成功。其中一些失败是因为模型在错误的抽象层次上解决了问题（打补丁而非进行更深层次的重构）。其他失败则显得不那么公平：它们解决了问题，但与原始任务的单元测试不匹配。</li><li><strong>多模态。</strong> 尽管更新后的 Claude 3.5 Sonnet 具备出色的视觉和多模态能力，但我们并未实现让其查看保存到文件系统或作为 URL 引用的文件的功能。这使得调试某些任务（尤其是来自 Matplotlib 的任务）特别困难，也容易导致模型产生幻觉。开发人员在这方面显然还有很大的改进空间——SWE-bench 已经推出了一项专注于多模态任务的新<a href="https://www.swebench.com/multimodal.html" target="_blank" rel="noreferrer">评估</a>。我们期待看到开发人员在不久的将来使用 Claude 在此评估中获得更高的分数。</li></ol><p>升级后的 Claude 3.5 Sonnet 在 SWE-bench Verified 上达到了 49% 的成绩，超过了之前的最佳水平（45%），且仅使用了简单的提示和两个通用工具。我们相信，使用新版 Claude 3.5 Sonnet 的开发人员将很快找到新的、更好的方法来提高 SWE-bench 分数，超越我们在此初步展示的成果。</p>`,57)])])}const d=s(l,[["render",i]]);export{m as __pageData,d as default};
