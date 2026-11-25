# Vtuber-Lithing Hardware Survey Policy

Last updated: 2026-11-22

The hardware survey is **optional and off until you say yes**. It sends a short,
anonymous list of your computer's main components so we can see which hardware
Vtuber-Lithing runs on. This page explains exactly what is sent, why, and how to
stop it at any time.

## When you are asked

The first time you open a version of the app that has the survey, it asks
once whether you want to share your hardware specs. The answer is **No** unless
you press **Share**. You can change it at any time in
**Settings → Privacy → Share anonymous hardware specs**, where **See what is
sent** shows the exact data before anything leaves your computer.

## What is sent

Only this, and only if you agreed:

| Field | Example |
|---|---|
| Processor model, maker and number of threads | `AMD Ryzen 7 5800X 8-Core Processor`, AMD, 16 |
| Installed memory (RAM), rounded to whole GB | 32 GB |
| Graphics card models and makers, and whether each is integrated or dedicated | `NVIDIA GeForce RTX 3070`, NVIDIA, dedicated |
| Operating system family | Windows, Linux |
| App version | 1.0.0 |

**Nothing else.** No name, account, email, location, IP address, serial
numbers, device or install IDs, file names, avatars, camera or microphone data,
and no usage or tracking data. The report carries no identifier, so reports
cannot be linked to each other or to you.

## When it is sent

Right after you agree, then at most once every 30 days, and again only if your
hardware changes. Only the official releases send it; development builds and
forks never do.

## How it is used

- To publish the **hardware statistics** on the website
  (vtuber-lithing.happyuky7.com/hardware-stats): which processors, graphics cards and
  amounts of memory are most used.
- To decide what to optimise and test, set sensible default performance
  profiles, and plan which hardware future versions must support.

It is **never** sold, shared with third parties, used for advertising, or
combined with any other data.

## How it is stored

- The server adds each report to monthly totals (for example, "GPU model X: one
  more") and then discards the report. Individual reports are not kept.
- Your IP address is seen by the server only to deliver the request and to
  limit abuse (in memory, for at most one hour); it is never written to disk or
  stored with the totals.
- The public statistics show only totals. Any component reported by fewer than
  5 computers in a month is grouped under **Other**, so rare hardware cannot
  point to a person.
- Monthly totals are kept to show trends over time.

## Turning it off

Untick **Share anonymous hardware specs** in **Settings → Privacy**. Nothing is
sent from then on. Because reports carry no identifier, what was sent before is
already part of anonymous totals and cannot be traced back to you or removed
individually.

## Changes

If this policy changes in a way that sends more data, the app asks you again
before sending anything. The current version is published with the app and on
the website, with a new date above.
