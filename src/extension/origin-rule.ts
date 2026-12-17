// Requests the extension makes itself (connectors, sign-in, model providers, read_url) carry an Origin header of
// chrome-extension://<id>. MCP servers must check Origin against DNS rebinding, and many refuse any origin they do not
// know: Notion's answers "Invalid Origin: <id>" to every request. The extension already has host access to every site,
// so the header protects nothing here; this session rule removes it from the extension's own requests only. Requests
// made by pages in the user's tabs are not touched (their initiator is the page, not the extension).
const RULE_ID = 9_001;

export async function dropOwnOrigin(): Promise<void> {
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  await dnr.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [
      {
        id: RULE_ID,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [{ header: 'origin', operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE }],
        },
        condition: {
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: [chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST],
        },
      },
    ],
  });
}
