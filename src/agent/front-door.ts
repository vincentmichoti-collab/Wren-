// The front door: a fast guess, in code and without a model, at what the user's message asks for. It decides only
// what the run prepares before its first model call, never what the agent may do:
//
//  - chat: talk that needs no page (a greeting, thanks, writing or explaining something that names no page). The run
//    skips the first snapshot and asks for a low reasoning effort.
//  - research: a question that needs several sources. The run skips the snapshot unless the message points at the
//    page, and a note steers the agent to the research tool.
//  - page: a question about the page in front of the user. The run takes the snapshot, as before.
//  - action: a task to carry out on pages. The run takes the snapshot, as before.
//
// When unsure the guess is "page" or "action", which prepare exactly what every run prepared before: a wrong guess
// costs a turn at worst, never a step the agent could not take.

export type Route = 'chat' | 'page' | 'action' | 'research';

/** Words that point at the page, the tab or something on screen. */
const DEICTIC =
  /\b(this|that|these|those|here|above|below|page|tab|site|website|article|post|video|screen|form|link|button|it)\b|这个|这篇|这页|页面|网页|此页|這個|這篇|頁面|網頁/i;

/** Verbs of acting on pages. */
const ACTION =
  /\b(click|press|tap|fill|submit|book|buy|order|purchase|checkout|sign ?(up|in)|log ?in|register|send|post|reply|add to|remove|delete|open|go to|navigate|visit|download|upload|type|enter|select|choose|scroll|close|subscribe|unsubscribe|apply|follow|like|share|save|bookmark|cancel|schedule|create|edit|update|change)\b|点击|填写|提交|打开|购买|下单|发送|下载|上传|登录|注册|删除|點擊|填寫|提交|打開|購買|發送|下載|上傳|登入|註冊|刪除/i;

/** Asking for several sources. */
const RESEARCH =
  /\b(research|compare|comparison|versus|vs\.?|pros and cons|alternatives?|best\b.*\b(for|to|of)|top \d+|latest|recent|news|reviews?|sources?|look up|find out|across)\b|调研|研究|比较|对比|最新|新闻|评测|調研|比較|對比|新聞|評測/i;

/** Talk that needs no page: greetings, thanks, and writing or explaining in general. */
const CHAT_WHOLE =
  /^(hi|hello|hey|yo|thanks|thank you|thx|ok|okay|cool|great|nice|good (morning|afternoon|evening)|你好|谢谢|謝謝|好的)[\s!.,?~]*$/i;
const CHAT_START =
  /^(please\s+)?(write|draft|compose|translate|explain|define|summarize the concept|what is an?|what are|who (is|was)|tell me (a|about)|give me (a|an|some) (joke|idea|name|example)|brainstorm|rephrase|rewrite|proofread|calculate|convert|what can you do|who are you|how do you work)\b/i;

/** The route for one message. `hasPageContext`: the message carries a selection or a file from the page. */
export function classify(text: string, hasPageContext = false): Route {
  const t = text.trim();
  if (!t) return 'page';
  if (hasPageContext) return ACTION.test(t) ? 'action' : 'page';
  if (CHAT_WHOLE.test(t)) return 'chat';
  // A URL in the message is something to read or act on; the words of its path (/post/, /order/) are not verbs.
  const words = t.replace(/https?:\/\/\S+|www\.\S+/gi, ' ');
  if (words !== t) return ACTION.test(words) ? 'action' : 'page';
  const deictic = DEICTIC.test(t);
  if (RESEARCH.test(t) && !ACTION.test(t.replace(RESEARCH, ''))) return 'research';
  if (ACTION.test(t)) return 'action';
  if (CHAT_START.test(t) && !deictic) return 'chat';
  return 'page';
}

/** Whether a research message still points at the page, so the snapshot is worth taking. */
export function pointsAtPage(text: string): boolean {
  return DEICTIC.test(text);
}

/** The note that steers a research question to the research tool. */
export const RESEARCH_NOTE =
  'this looks like a question that needs several sources: call research once with its sub-questions, rather than opening tabs one by one.';
