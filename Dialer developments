```
# Dialer developments, 2026-12-08

## Status
- Build B (secondary build, made fresh from the parameters spec) is kept for comparison with the production dialer (send-minutes.js).
- Dry run: not yet run.
- Scheduled member send: off.
- Gates still open: (a) Lumo's pre-deploy review, (b) a passing current dry run, (c) Tom's explicit go.
- Changes stay local and unpushed until Tom says go.

## Qwen's integrated files
- browser.js
- dialer.js
- qwen.js
- split.js

## The four fixes
1. waitForFunction argument order corrected.
2. API branch with continue.
3. endOfSentPart extraction.
4. Baseline taken after verifySend.

## Settings
- Split caps: 12,000 characters / 3,000 tokens per part.
- Send order reversed (part 8 first).
- Qwen API sends each part.
- DRY_RUN env var gates GitHub writes.
- Qwen endpoint: dashscope-intl.aliyuncs.com (Singapore). Free quota is Singapore-only. Prefer qwen-plus over qwen-max.

## Dec 7 eye2.ai test (mixed, gate not met)
- Members did not run.
- Parts 8 and 7 failed verification (sends likely landed, marker not found in chat within 60 seconds).
- Part 6 verified, but reply capture was empty.
- eye2.ai is a test target for the pasting function only, not a member.

## Known gaps
- Build B does not log the conversation URL on verification failure.
- Reply capture needs fixing.
- Resume re-run on eye2.ai started to test the cold-start theory.

## Waiting on
- Tom's direction.
- Lumo's review.
```
