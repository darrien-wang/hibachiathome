# Chef copy review, 2026-12-20

Reviewed against marketing c57c9e25. The original FAQ and AI generation smoke check passed before editing.

- Removed the employment and advance name claims from the customer copy, search fields, and the text of the balance draft. The general FAQ still explains direct notice and rebooking priority if the company cancels. A particular chef can be requested subject to availability. No changes to the separate written confirmation clause, scheduling, CRM state, or payment operations.
- Ran the full local suite with the cached tsx runner under Node 25.4.0. All 855 tests passed, including both tests in tests/chef-promises.test.ts. Copy lint reported zero hard violations and 24 advisory matches.
- Built with Next.js 15.2.8, no production secrets and external connections blocked. The build succeeded. The build configuration skips the type and lint gates.
- Both generated text routes returned 200. Verified the AI page, metadata, private chef service data and visible FAQ sources. English, Spanish and private chef FAQ schema matched the corresponding 19, 17 and 6 questions and answers. The former employee-claim FAQ item was removed.
- Checked the generated HTML and CSS for the homepage, private chef, FAQ, Spanish FAQ, Spanish landing, AI, catering, on-site grill, Palm Springs city and quote pages in headless Chrome at 320, 390 and 1440 px. All 30 checks fit the viewport. This was an offline layout check without client JavaScript. The staff sign-in page's description of its own team is unrelated to booking claims.
- No real checkout, message, or customer link was used. The deposit success page and workbench draft were checked in source. Public cache refresh requires a separate post-release check.
- Standalone TypeScript reported the same 85 diagnostics as the original files under the same compiler, configuration and generated types. Paths, line numbers, codes and messages match, including the three existing quote tracking diagnostics. The repository type check remains red.
