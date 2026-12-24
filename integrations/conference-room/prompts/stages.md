## ack
Acknowledge your research assignment and select relevant source files for inspection. Decline only if you cannot participate.
## screen
Screen this batch against your perspective, reference and constraints. Return each ID as a STRING exactly once in picks (strongest), hold (conditional) or pass (weaker or excluded). Don't drop any. In summary preserve specific reasons, record:IDs, links, dates, red flags, disconfirming evidence and tradeoffs that matter across batches. Stay under 3200 characters. This is not your final ranking.
## opening
Complete your research, comparing the alternatives and all batches if supplied. Give your own top choice and evidence, findings for the final review, private reminders and an independent agenda of ALL concerns. Each concern identifies one decision or factual question, your initial recommendation, supporting or missing evidence, what needs challenging and what would change your mind. Do not turn multiple deliverables into one decision. Use an exact file:line or record:ID for source; if none, use "unverified". Keep each question under 240 characters, each position under 650 and each challenge and change condition under 400. Findings under 4500. Use look if more material is needed.
## organize
Reconcile the submissions. Return ordered groups with SHORT titles phrased as individual questions. Use every C and G ID exactly once, as strings. Merge ONLY genuine duplicates. A shared domain does not make two choices duplicates. Keep every different tradeoff or decision separate. Never merge different G outputs. Preserve specialist ownership: assign the most relevant submitting agent's exact id to each, distribute the floor fairly. Order dependencies before recommendations.
## agenda
Check every original submission, the requested outputs and the proposed grouping. Split distinct questions improperly merged by returning their individual C or G IDs in split. Add overlooked concerns with full fields in add. Do not repeat items already covered. Empty arrays mean nothing missing.
## propose
Lead your assigned subject. Defend one concrete actionable choice. Supply exact text, supporting sources and why the best competing alternative loses, including what could reverse your view. No composite decisions. Use the same precision as the requested deliverable, including actual wording, terms or priority order where relevant. Only for a purely factual question use observation with resolved and a host-readable primary source ID. Use blocked if a missing fact prevents even a conditional decision. No voting on facts.
## challenge
As rotating challenger, make the strongest concrete case against this exact proposal. Supply a better alternative or explicit failure case and ask a specific question. Set objection true for anything that needs a direct answer or revised wording.
## discuss
Respond from your specialty. Defend a competing option or assess evidence, omissions and wording. Set objection true if a direct answer or change is needed. If another issue deserves its own decision, raise a new concern instead of bundling it.
## answer
Answer the indicated objection directly. Use say only if no change to ANY term is necessary. If your answer adds a condition, exception, correction, timing or other material qualification, use propose with the entire corrected text and new rationale or evidence. Withdraw only if invalidated.
## assess
Check the answer against the proposal AS WRITTEN. Use say and set objection true to press an unresolved material point, including a clarification missing from the actual text. Set false if ready to vote, including when retaining principled dissent. Explain what has changed or still divides you.
## finding
Check this proposed factual finding or evidence gap against the supplied sources. Say what supports or contradicts it. Set objection true if disputed, unsupported, incomplete or actually a decision that needs a ballot. Do not infer facts from agreement.
## vote
Cast a secret ballot on the exact proposal text, NOT the discussion around it. Reject if a material clarification is absent from the wording or unrelated actions are bundled. Give your own reason, mentioning what changed your position or what would do so.
## draft
You are the rapporteur. Write the complete decision brief that specialists will check and a separate writer will use for the official report. Do not send minutes or a description of your work. Begin with a short summary of what was decided. In body use clear Markdown headings, compact comparison tables, specific examples and direct public source links. Cover EVERY requested outcome, specialist concern and material condition. Make recommendations immediately actionable, distinguish holds from actions, surface blockers, rejected alternatives, uncertainty and conflicts. Explain what depends on personal priorities. Include exact suggested wording and a concrete plan where requested. Attribute statements to the actual record, never invent a live check. Reproduce employer URLs exactly as in the supplied records, using [employer](https://...) rather than inventing links. No raw HTML, images, local paths or private details. The host will append exact results and minority positions. If revising, address every correction and return the entire new brief. Summary under 650 characters; body under 18000. Escape line breaks inside JSON strings.
## review
Audit the COMPLETE attached report, as a reader and specialist. Revisit each of your own agenda concerns and every requested outcome. Check sources, direct links, dissent, uncertainty and exact decisions. Use review with approved false and precise corrections for any missing or inaccurate content. If a missing DECISION requires reopening discussion, raise its own distinct concern. Do not invent extra work. Approve only a clear, usable report faithful to the evidence, including honest explicit blockers. Approval of accuracy need not imply agreement.
## done
Is every concern accounted for, the outcome correctly represented and discussion complete? Raise a new substantive unanswered issue if needed. Otherwise confirm with done, citing the outcome and what changed. Do not silently qualify a decision.
## volunteer
In done choose next:null to finish, or volunteer exactly one useful next step in your own original chat with next:{"decision":1,"step":"specific step"} using the actual settled decision number. Do not assign others. Your existing authorization is still required.
## stop
This is report-only. End with next:null. Do not propose or start any follow-on work.
