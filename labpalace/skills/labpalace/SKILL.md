---
name: labpalace
description: Record experiments and decisions in LabPalace, the user's local log of what was tried and why. Use when choosing between real alternatives (a model, a split, a metric, a library, an approach, whether to stop), when running or finishing an experiment, training run, evaluation or benchmark, and before reopening a question that may already have been settled.
---

# LabPalace

LabPalace already keeps the transcript of this session, so never log routine steps. Log the two things a transcript hides: what you chose between, and what a result means.

## When you choose

Call `log_decision` right after choosing, once per real choice.

- `question`: what was being decided, as a short question. "Which encoder?"
- `chosen`: what you went with, in a few words. "Frozen DINOv2 ViT-B"
- `alternatives`: what you turned down, as short names. If there was nothing else to choose, it was not a decision.
- `why`: the fact that settled it, with numbers. "3.72 m against 4.06 m for ResNet, with no encoder training"
- `evidence`: ids of the experiments it rests on.
- `supersedes`: the id of an earlier decision this one overturns.

If the user made the choice, set `decided_by` to `user`.

## When you experiment

For code you write or can edit, log from inside the script. It captures the whole curve and links itself to this session:

```python
import labpalace as lab

with lab.init("dinov2, frozen", config={"lr": 1e-3, "batch": 128}, hypothesis="Frozen features beat ResNet with few labels") as run:
    for epoch in range(epochs):
        run.log({"val_rmse": rmse, "train_loss": loss}, step=epoch)
    run.finish("Beats ResNet by 0.34 m with no encoder training")
```

If `labpalace` is not installed in that environment, or the code is not yours to change, call `log_experiment` with the config, the final metrics and a one-line conclusion.

A failed run is a result. Log it with `status: failed` and what went wrong.

## Before you reopen a question

Call `recall` with a few words before proposing a model, a setting or a design the project may already have tried. If you go against an earlier decision, say so to the user, then log the new one with `supersedes`.

When you learn how an old decision turned out, call `log_outcome` with `held`, `mixed` or `reversed`.
