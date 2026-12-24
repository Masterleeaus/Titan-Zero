# NOTICE: chatbot-builder

These two files are copied unchanged from the Chatbot extension in Clean-Hub. Licence terms are in the
Clean-Hub source at `app/Extensions/Chatbot/THIRD_PARTY_NOTICES.md`.

| File | Source (Clean-Hub) | SHA-256 |
| --- | --- | --- |
| titan-shell-builder.js | `/home/claude/scan-gh/Clean-Hub/app/Extensions/Chatbot/public/vendor/chatbot/js/titan-shell-builder.js` | `a0f3f30415456074d31f11e6fa09be6263c778b8f5745818486e739cc314c634` |
| titan-operational-screens.js | `/home/claude/scan-gh/Clean-Hub/app/Extensions/Chatbot/public/vendor/chatbot/js/titan-operational-screens.js` | `47730ca2b974870691aa082ed21668ba034d580d8d1f81b4cf16d16e1714d6c6` |

Copied on 2026-11-02 into the Desk work copy `merged4`. Neither file has been edited.

Check before copying: both files were searched for browser-side calls to OpenAI, Anthropic, Gemini,
OpenRouter and ElevenLabs. None were found.


## Native PWA integration direction — 23 December 2026

#788 owns the unified native mobile shell and shared renderer. Retained assets are donor evidence, not production acceptance. Retire legacy product switching and misleading local KPI fallbacks while preserving required migration aliases. Verify actual mounted callers, manifest, service worker, scope, update, offline and role isolation. #1349 is partial preview cleanup only.
