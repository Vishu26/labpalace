"""A made-up palace, for looking around before you have one of your own. Marked as sample data on every page."""
from __future__ import annotations

import math
import random
import time
from datetime import date, timedelta

from . import store


class X:
    """An experiment: its name, config, and the curve its headline metric follows."""

    def __init__(self, name, end, config, kind="train", epochs=24, hypothesis=None, showed=None, status="finished", overfit=0.0, metric=None):
        self.name, self.end, self.config, self.kind, self.epochs = name, end, config, kind, epochs
        self.hypothesis, self.showed, self.status, self.overfit, self.metric = hypothesis, showed, status, overfit, metric


class P(str):
    """Something the person asks later in the same session."""


def D(question, chosen, over, why, outcome=None, origin="reported"):
    return {"question": question, "chosen": chosen, "alternatives": over, "why": why, "outcome": outcome, "origin": origin}


def _wings():
    b = dict
    return [
        ("canopy-height", ("val_rmse", 9.4), "src/canopy/model.py", [
            ("claude", 62, "Check the split for leakage", "Validation error looks too good for this little data. Is the split leaking?", [
                "Neighbouring tiles overlap by 64 px, so a random split puts almost the same forest on both sides. I'll measure how much that flatters us.",
                X("resnet50, random tiles", 2.91, b(encoder="resnet50", split="random", lr=3e-4, batch=64), metric="random_split_rmse", hypothesis="If tiles leak, error will jump when whole blocks are held out"),
                X("resnet50, 10 km blocks", 4.38, b(encoder="resnet50", split="blocks", lr=3e-4, batch=64), showed="The random split hid a third of the error"),
                P("Ouch. So which split do we report from now on?"),
                D("How should tiles be split?", "Hold out 10 km blocks", ["Random tiles", "Split by scene"], "Error rises from 2.91 m to 4.38 m once neighbours are kept apart, so the old number was leakage", "held")]),
            ("chatgpt", 57, "Choose a loss for tall trees", "We keep undershooting anything above 30 m. What should we change in the loss?", [
                X("huber", 4.31, b(encoder="resnet50", loss="huber", lr=3e-4, batch=64)),
                X("balanced huber", 4.06, b(encoder="resnet50", loss="balanced huber", lr=3e-4, batch=64), showed="Tall trees improve by 1.9 m, short ones hold"),
                X("quantile 0.6", 4.52, b(encoder="resnet50", loss="quantile", lr=3e-4, batch=64)),
                D("Which loss handles tall trees?", "Huber weighted by height bin", ["Plain Huber", "Quantile loss at 0.6"], "Error drops to 4.06 m overall, and it is the only one that does not trade away short trees", "held")]),
            ("claude", 48, "Try a pretrained satellite encoder", "Would a remote sensing foundation model beat ResNet here?", [
                X("dinov2 vit-b, frozen", 3.72, b(encoder="dinov2-b", frozen=True, lr=1e-3, batch=128), hypothesis="Frozen features should beat ResNet with so few labels"),
                X("prithvi, frozen", 3.94, b(encoder="prithvi", frozen=True, lr=1e-3, batch=128)),
                D("Which encoder?", "Frozen DINOv2 ViT-B", ["ResNet-50", "Prithvi, frozen"], "3.72 m against 4.06 m for the best ResNet, with no encoder training at all", "held"),
                P("Would unfreezing the last few blocks buy us more?"),
                X("dinov2 vit-b, last 4 blocks", 3.61, b(encoder="dinov2-b", frozen=False, lr=5e-5, batch=32), overfit=0.25),
                D("Unfreeze the last blocks?", "Keep it frozen", ["Unfreeze the last 4 blocks"], "Unfreezing buys 0.11 m for six times the GPU hours, and starts to overfit after epoch 15")]),
            ("gemini", 40, "Add radar next to optical", "Sentinel-1 is free. Is it worth adding?", [
                X("optical + sar, early fusion", 3.66, b(encoder="dinov2-b", bands=14, fusion="early", lr=1e-3, batch=128)),
                X("optical + sar, late fusion", 3.41, b(encoder="dinov2-b", bands=14, fusion="late", lr=1e-3, batch=128), showed="Most of the gain is under cloud"),
                D("How should radar be fused?", "Late fusion with its own small encoder", ["Early fusion", "Leave radar out"], "3.41 m against 3.66 m, and it still works when the optical image is cloudy", "held")]),
            ("claude", 33, "Learning rate and batch sweep", "Sweep the head's learning rate before we scale up.", [
                *[X(f"lr {lr:g}, batch {bs}", end, b(encoder="dinov2-b", fusion="late", lr=lr, batch=bs), kind="sweep", status=st) for lr, bs, end, st in
                  [(3e-4, 64, 3.52, "finished"), (3e-4, 256, 3.66, "finished"), (1e-3, 64, 3.38, "finished"), (1e-3, 256, 3.41, "finished"), (3e-3, 64, 3.31, "finished"), (3e-3, 256, 3.27, "finished"), (1e-2, 64, 4.9, "failed"), (1e-2, 256, 3.58, "finished")]],
                D("Which learning rate and batch size?", "lr 3e-3 with batch 256", ["lr 3e-3 with batch 64", "lr 1e-3 with batch 64"], "Best of eight at 3.27 m, and one step below the rate that diverged", "mixed")]),
            ("chatgpt", 12, "Predict uncertainty too", "Foresters want error bars. What is the cheapest honest way?", [
                X("ensemble of 5", 3.19, b(encoder="dinov2-b", method="ensemble", members=5), kind="eval"),
                X("mean and variance head", 3.29, b(encoder="dinov2-b", method="variance head", members=1), kind="train"),
                D("How should we give error bars?", "A mean and variance head", ["An ensemble of five", "Monte Carlo dropout"], "Covers 89% of field plots at the 90% level for one model's cost, against 91% for five", None),
                P("Good. Ask me which interval to print, I know what the survey uses."),
                D("Which interval should we report?", "90%", ["68%", "95%"], "Matches the field survey's own reporting", None, "asked")]),
            ("claude", 2, "Test on a new country", "Does it survive Gabon without any local labels?", [
                X("gabon, zero shot", 5.84, b(encoder="dinov2-b", region="gabon", labels=0), kind="eval", metric="gabon_rmse", showed="Bias, not noise: everything reads about 4 m short"),
                X("gabon, 200 plots", 3.77, b(encoder="dinov2-b", region="gabon", labels=200), kind="train", epochs=12, metric="gabon_rmse", showed="As good as at home, from three days of field work"),
                D("Adapt the model or recalibrate it?", "Recalibrate with 200 local plots", ["Fine-tune the head", "Ship it zero shot"], "The error is a steady offset, and 200 plots bring it from 5.84 m to 3.77 m", None)])]),
        ("birdsong-id", ("val_cmap", 0.08), "birdsong/train.py", [
            ("chatgpt", 54, "Baseline on spectrograms", "Set up a baseline for 214 species.", [
                X("effnet-b0, mel 128", 0.612, b(model="effnet-b0", mels=128, seconds=5)), X("effnet-b0, mel 64", 0.574, b(model="effnet-b0", mels=64, seconds=5)),
                D("Which input should the baseline use?", "128 mel bands over 5 seconds", ["64 mel bands", "Raw waveform"], "0.612 against 0.574, and it still trains in under an hour", "held")]),
            ("claude", 45, "Handle the rare species", "Half the species have under 20 clips. What can we do?", [
                X("focal loss", 0.628, b(model="effnet-b0", loss="focal", sampler="uniform")), X("class balanced sampler", 0.661, b(model="effnet-b0", loss="bce", sampler="balanced"), showed="Rare species double, common ones lose 0.01"),
                D("How should rare species be treated?", "Sample classes evenly", ["Focal loss", "Merge rare species by genus"], "0.661 against 0.628, and birders need species, not genus", "held")]),
            ("gemini", 36, "Pull in unlabelled recordings", "We have 9,000 hours of forest audio with no labels.", [
                X("pseudo labels, round 1", 0.694, b(model="effnet-b0", pseudo=1, threshold=0.9)), P("That worked. Does a second round help again?"), X("pseudo labels, round 2", 0.689, b(model="effnet-b0", pseudo=2, threshold=0.9), overfit=0.03),
                D("How many rounds of pseudo labels?", "One", ["Two rounds", "None"], "The second round starts repeating its own mistakes: 0.694 falls to 0.689", "held")]),
            ("claude", 24, "Swap in a pretrained audio model", "Is BirdNET's embedding better than training our own?", [
                X("birdnet embedding + linear", 0.741, b(model="birdnet", head="linear")), X("birdnet embedding + mlp", 0.752, b(model="birdnet", head="mlp"), showed="Beats everything we trained ourselves"),
                D("Train our own model or build on BirdNET?", "Build on BirdNET embeddings", ["Keep training EfficientNet"], "0.752 against 0.694 with a head that trains in two minutes", None)]),
            ("chatgpt", 5, "Pick a threshold per species", "Rangers get too many false alarms.", [
                D("One threshold or one per species?", "One per species, tuned for 95% precision", ["A single 0.5 threshold", "Top 3 species per clip"], "False alarms fall from 31 to 6 a day at the pilot site", None)])]),
        ("flood-mapping", ("val_miou", 0.22), "flood/segment.py", [
            ("gemini", 43, "Compare segmentation models", "Which architecture should we start from?", [
                X("unet r34", 0.683, b(model="unet", encoder="r34")), X("segformer b2", 0.727, b(model="segformer", encoder="b2")), X("mask2former", 0.731, b(model="mask2former", encoder="swin-t")),
                D("Which model do we start from?", "SegFormer B2", ["U-Net", "Mask2Former"], "Within 0.004 of Mask2Former at a quarter of the latency", "held")]),
            ("claude", 28, "Stop calling shadows water", "Mountain shadows keep showing up as floods.", [
                X("segformer + slope", 0.758, b(model="segformer", encoder="b2", extra="slope")), X("segformer + hard negatives", 0.749, b(model="segformer", encoder="b2", extra="shadows")),
                D("How do we remove false water in shadows?", "Give the model terrain slope", ["Mine shadow tiles as hard negatives", "Mask steep ground afterwards"], "0.758 against 0.749, and it needs no new labels", None)]),
            ("chatgpt", 9, "Fit it on the field laptop", "It has to run without a network.", [
                X("int8, cpu", 0.751, b(model="segformer", encoder="b2", precision="int8"), kind="bench"),
                D("How do we get it onto a laptop?", "Quantise to int8", ["Distil to B0", "Send tiles to a server"], "Loses 0.007 mIoU and runs a scene in 40 seconds on the CPU", None)]),
            ("claude", 0, "Hide the seams between tiles", "You can see the tile borders in the flood maps. Fix that.", [
                X("overlap 64 px", 0.766, b(model="segformer", encoder="b2", overlap=64), epochs=6, showed="The seams are gone"), X("overlap 128 px", 0.767, b(model="segformer", encoder="b2", overlap=128), epochs=6),
                D("How far should tiles overlap?", "64 px, averaged", ["No overlap", "128 px"], "Seams disappear at 64 px, and 128 px doubles the time for 0.001", None),
                X("overlap 64 px, four seasons", 0.77, b(model="segformer", encoder="b2", overlap=64, seasons=4), epochs=6, status="running")])]),
        ("ticket-triage", ("macro_f1", 0.31), "triage/finetune.py", [
            ("claude", 35, "Prompt or fine-tune", "We have 6,000 labelled tickets. Do we even need to fine-tune?", [
                X("few shot, 12 examples", 0.742, b(method="prompt", shots=12), kind="eval", epochs=2), P("Now fine-tune something small and compare."), X("lora r16", 0.815, b(method="lora", rank=16, lr=2e-4), epochs=8),
                D("Prompt a large model or fine-tune a small one?", "Fine-tune a small model with LoRA", ["Few-shot prompting"], "0.815 against 0.742 on the 900 held-out tickets, at a fraction of the cost per ticket", None)]),
            ("chatgpt", 17, "Settle the LoRA rank", "Quick sweep over rank.", [
                *[X(f"lora r{r}", e, b(method="lora", rank=r, lr=2e-4), kind="sweep", epochs=8) for r, e in ((4, 0.794), (8, 0.811), (32, 0.819), (64, 0.817))],
                D("Which LoRA rank?", "Rank 8", ["Rank 16", "Rank 32"], "Rank 32 gains 0.008, inside the 0.012 spread between seeds", None)]),
            ("claude", 1, "Decide what to do when unsure", "What should happen to tickets the model is not sure about?", [
                D("What happens below 0.7 confidence?", "Send the ticket to a person", ["Use the top guess", "Ask a larger model"], "Those are 11% of tickets and half of all mistakes", None, "asked")])]),
        ("demand-forecast", ("wape", 0.44), "forecast/run.py", [
            ("chatgpt", 26, "Beat the seasonal baseline", "Can anything beat last year's numbers?", [
                X("seasonal naive", 0.241, b(model="naive"), kind="eval", epochs=2), X("lightgbm, 90 lags", 0.183, b(model="lightgbm", lags=90), epochs=14), P("Try a neural one too before we settle."), X("temporal fusion", 0.189, b(model="tft", lags=90), overfit=0.01),
                D("Which forecaster?", "LightGBM with 90 days of lags", ["Temporal Fusion Transformer", "Seasonal naive"], "0.183 against 0.189, and it retrains in four minutes instead of three hours", "held")]),
            ("gemini", 6, "Account for promotions", "Promotions break the forecast every month.", [
                X("lightgbm + promo calendar", 0.161, b(model="lightgbm", lags=90, promo=True), epochs=14),
                D("How should promotions enter the model?", "As a calendar known in advance", ["Drop promotion weeks", "A separate model"], "Error falls from 0.183 to 0.161, all of it in promotion weeks", None)])]),
        ("feature-store", None, "store/schema.sql", [
            ("claude", 31, "Choose where features live", "We recompute the same features in four repos.", [
                D("Where do shared features live?", "Parquet files with a small catalogue", ["A managed feature store", "Postgres"], "Every reader is a batch job, so nothing needs millisecond lookups", None),
                D("How are features versioned?", "By the hash of the code that made them", ["By date", "By hand"], "Two people already shipped different features under one date", None)]),
            ("gemini", 3, "Backfill two years of history", "Rebuild everything with the new definitions.", [
                D("Backfill in one job or month by month?", "Month by month", ["One job"], "A failure costs one month instead of the whole run", None)])]),
    ]


def build(db) -> None:
    random.seed(7)
    now, n = time.time(), 0
    for wing, metric, file, rooms in _wings():
        for agent, days, title, prompt, steps in rooms:
            n += 1
            morning = time.mktime((date.today() - timedelta(days)).timetuple())
            room, clock, seq = f"sample-{n:02d}", min(morning + random.choice((9.1, 10.4, 13.2, 14.8, 16.3, 20.2)) * 3600 + random.uniform(0, 1800), now - 5400), 0
            began = clock

            def event(kind, text=None, verb=None, title=None, output=None, ok=1, seconds=None, wait=40):
                nonlocal clock, seq
                seq += 1
                clock += random.uniform(0.4, 1.6) * wait
                key = f"{room}:{seq}"
                store.put(db, "events", {"id": key, "room": room, "seq": seq, "ts": clock, "kind": kind, "verb": verb, "title": title, "input": text, "output": output,
                                         "ok": ok if kind == "act" else None, "seconds": seconds})
                store.index(db, key, verb or kind, room, title, text)
                return key

            event("prompt", prompt)
            event("act", None, "read", file, f"[{file}: 214 lines]", seconds=0.1)
            event("act", None, "search", metric[0] if metric else "features", f"{file}:88\nconfigs/base.yaml:12", seconds=0.2)
            for step in steps:
                if isinstance(step, P):
                    event("prompt", step)
                elif isinstance(step, str):
                    event("say", step)
                elif isinstance(step, X):
                    if step.kind != "sweep":
                        event("act", "\n".join(f"+ {k}: {v}" for k, v in step.config.items()), "edit", f"configs/{step.name.split(',')[0].replace(' ', '-')}.yaml", "", seconds=0.1)
                    key, start = step.metric or metric[0], metric[1]
                    points, lines = _curve(key, start, step)
                    command = f"python {file} " + " ".join(f"--{k} {v}" for k, v in step.config.items())
                    took = step.epochs * random.uniform(50, 160)
                    failed, going = step.status == "failed", step.status == "running"
                    seen = event("act", command, "run", f"Run {step.name}", "\n".join(lines) + ("\nRuntimeError: loss is NaN" if failed else ""), None if going else int(not failed), None if going else took, wait=60)
                    last = {k: v for k, _, v in points}
                    store.put_run(db, points=points, id=store.stable_id("r", wing, step.name), wing=wing, room=room, event=seen, ts=clock, ended=now if going else clock + took, name=step.name, kind=step.kind,
                                  hypothesis=step.hypothesis, conclusion=step.showed or ("Loss became NaN at epoch 7" if failed else None), command=command, config=step.config, metrics=last, status=step.status, origin="reported")
                    clock = now if going else clock + took
                else:
                    event("say", f"{step['why']}. So: {step['chosen'][0].lower() + step['chosen'][1:]}.")
                    asked = step["origin"] == "asked"
                    seen = event("act", None, "ask" if asked else "log", step["question"] if asked else "log_decision", step["chosen"], seconds=20 if asked else 0.1)
                    named = [r["id"] for r in db.execute("SELECT id FROM runs WHERE room=? AND kind != 'sweep'", (room,))]
                    store.put_decision(db, id=store.stable_id("d", wing, step["question"]), wing=wing, room=room, event=seen, ts=clock, decider="you" if asked else agent,
                                       evidence=named or None, confidence=None if asked else round(random.uniform(0.62, 0.95), 2), **step)
            if isinstance(steps[-1], dict):
                event("say", f"Done. {steps[-1]['chosen']}. The configs and results are committed.")
            store.put(db, "rooms", {"id": room, "wing": wing, "agent": agent, "title": title, "cwd": f"~/{wing}", "branch": "main", "started": began, "ended": clock,
                                    "tokens_in": random.randint(60, 400) * 1000, "tokens_out": random.randint(8, 60) * 1000})


def _curve(key, start, step):
    """A learning curve that starts high (or low), settles at the stated value, and overfits if told to."""
    points, lines, pace = [], [], step.epochs / random.uniform(4, 6)
    stop = 7 if step.status == "failed" else 4 if step.status == "running" else step.epochs
    for epoch in range(1, stop + 1):
        settle = math.exp(-(epoch - 1) / pace) - math.exp(-(step.epochs - 1) / pace) * (epoch - 1) / max(1, step.epochs - 1)
        jitter = random.gauss(0, abs(start - step.end) * 0.02) * (epoch < stop)
        late = step.overfit * max(0, epoch / step.epochs - 0.6) / 0.4
        better_low = start > step.end
        value = step.end + (start - step.end) * settle + jitter + (late if better_low else -late) - (step.overfit if better_low else -step.overfit) * (step.overfit > 0)
        if step.status == "failed":
            value = start * (0.7 + 0.09 * (epoch - 1) ** 1.7)
        loss = 0.08 + 1.4 * math.exp(-(epoch - 1) / pace) * random.uniform(0.96, 1.04)
        value = step.end if epoch == stop and step.status == "finished" else value
        points += [(key, epoch, round(value, 4)), ("train_loss", epoch, round(loss, 4))]
        lines.append(f"epoch {epoch:>2}/{step.epochs}  train_loss {loss:.4f}  {key} {value:.4f}")
    return points, lines
