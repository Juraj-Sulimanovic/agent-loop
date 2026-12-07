// The run model's golden snapshots (tests/golden/snapshot), for the panel's tests: the test kit
// imports only code. Written with the goldens by `UPDATE_GOLDEN=1 python3 -m unittest
// tests.test_runmodel`, and checked against them there. Do not edit by hand.

import type { Snapshot } from '../types'

export const GOLDEN: Record<string, Snapshot> = {
  "mid-build": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "running",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101198000,
    "finishedMs": null,
    "nowMs": 1793101200000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 3,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 2
      },
      {
        "name": "Review",
        "done": 1,
        "total": 2
      },
      {
        "name": "Handoff",
        "done": 1,
        "total": 2
      }
    ],
    "progress": {
      "done": 6,
      "total": 12
    },
    "counts": {
      "ready": 1,
      "needsHuman": 0,
      "deferred": 1
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Review",
        "stage": "review-spec",
        "status": "",
        "rounds": 1,
        "risk": "high",
        "why": "",
        "running": [
          {
            "label": "review-correctness",
            "startMs": 1793101198000,
            "tool": "codex"
          },
          {
            "label": "review-spec",
            "startMs": 1793101198000,
            "tool": "codex"
          }
        ],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files"
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000
          },
          {
            "name": "review",
            "state": "running",
            "startMs": 1793101198000,
            "endMs": null,
            "marks": {
              "done": 1,
              "total": 3
            }
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Plan",
        "stage": "waiting",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "waits for #824",
        "running": [],
        "steps": [
          {
            "name": "waited",
            "state": "waiting",
            "startMs": 1793100820000,
            "endMs": null,
            "note": "#824"
          }
        ],
        "diff": ""
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": null,
    "log": [
      "11:32:32 run 20261027-113232: 4 ticket(s)",
      "11:33:40 #827: waits for #824",
      "11:39:58 #824 review-spec (codex)",
      "11:39:58 #824 review-correctness (codex)"
    ],
    "writtenAtMs": 1793101200000,
    "pid": 4242,
    "countsText": "1 ready · 1 deferred",
    "livenessLabel": "running"
  },
  "finished": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "finished",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101200000,
    "finishedMs": 1793101200000,
    "nowMs": 1793101200000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 4,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 2
      },
      {
        "name": "Review",
        "done": 2,
        "total": 2
      },
      {
        "name": "Handoff",
        "done": 2,
        "total": 2
      }
    ],
    "progress": {
      "done": 8,
      "total": 8
    },
    "counts": {
      "ready": 1,
      "needsHuman": 1,
      "deferred": 2
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Done",
        "stage": "done",
        "status": "needs-human",
        "rounds": 1,
        "risk": "high",
        "why": "the handoff step failed twice; `supersprint.py run --resume 20261027-113232` tries only the handoff again",
        "running": [],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files",
            "tokens": 21000,
            "costUsd": 0.05
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000,
            "tokens": 40000,
            "costUsd": 0.25
          },
          {
            "name": "review",
            "state": "done",
            "startMs": 1793101198000,
            "endMs": 1793101199000,
            "marks": {
              "done": 3,
              "total": 3
            }
          },
          {
            "name": "handoff",
            "state": "failed",
            "startMs": 1793101200000,
            "endMs": 1793101200000,
            "reason": "claude exited 1: overloaded"
          }
        ],
        "diff": ""
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000,
            "tokens": 1000
          },
          {
            "name": "review",
            "state": "done",
            "startMs": 1793100961000,
            "endMs": 1793101050000,
            "marks": {
              "done": 2,
              "total": 2
            },
            "result": "1 major, 2 minor"
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "waits on #824, which did not finish ready",
        "running": [],
        "steps": [
          {
            "name": "waited",
            "state": "done",
            "startMs": 1793100820000,
            "endMs": 1793101200000,
            "note": "#824"
          }
        ],
        "diff": ""
      }
    ],
    "usage": {
      "tokens": 62000,
      "costUsd": 0.3,
      "agents": 3
    },
    "estimateMs": null,
    "log": [
      "11:39:58 #824 review-correctness (codex)",
      "11:40:00 #824 handoff failed: claude exited 1: overloaded",
      "11:40:00 #824 handoff2 failed: claude exited 1: overloaded",
      "11:40:00 run 20261027-113232 finished"
    ],
    "writtenAtMs": 1793101500000,
    "pid": 4242,
    "countsText": "1 ready · 1 needs you · 2 deferred",
    "livenessLabel": "finished 11:40 · 1 ready · 1 needs you · 2 deferred"
  },
  "stopped": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "stopped",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101198000,
    "finishedMs": null,
    "nowMs": 1793101198000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 3,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 2
      },
      {
        "name": "Review",
        "done": 1,
        "total": 2
      },
      {
        "name": "Handoff",
        "done": 1,
        "total": 2
      }
    ],
    "progress": {
      "done": 6,
      "total": 12
    },
    "counts": {
      "ready": 1,
      "needsHuman": 0,
      "deferred": 1
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Review",
        "stage": "review-spec",
        "status": "",
        "rounds": 1,
        "risk": "high",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files"
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000
          },
          {
            "name": "review",
            "state": "failed",
            "startMs": 1793101198000,
            "endMs": 1793101199000,
            "marks": {
              "done": 1,
              "total": 3
            }
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Plan",
        "stage": "waiting",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "waits for #824",
        "running": [],
        "steps": [
          {
            "name": "waited",
            "state": "done",
            "startMs": 1793100820000,
            "endMs": 1793101198000,
            "note": "#824"
          }
        ],
        "diff": ""
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": null,
    "log": [
      "11:32:32 run 20261027-113232: 4 ticket(s)",
      "11:33:40 #827: waits for #824",
      "11:39:58 #824 review-spec (codex)",
      "11:39:58 #824 review-correctness (codex)"
    ],
    "writtenAtMs": 1793101200000,
    "pid": 4242,
    "countsText": "1 ready · 1 deferred",
    "livenessLabel": "stopped · resume: supersprint.py run --resume 20261027-113232 --detach"
  },
  "quiet": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "quiet",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101198000,
    "finishedMs": null,
    "nowMs": 1793101860000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 3,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 2
      },
      {
        "name": "Review",
        "done": 1,
        "total": 2
      },
      {
        "name": "Handoff",
        "done": 1,
        "total": 2
      }
    ],
    "progress": {
      "done": 6,
      "total": 12
    },
    "counts": {
      "ready": 1,
      "needsHuman": 0,
      "deferred": 1
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Review",
        "stage": "review-spec",
        "status": "",
        "rounds": 1,
        "risk": "high",
        "why": "",
        "running": [
          {
            "label": "review-correctness",
            "startMs": 1793101198000,
            "tool": "codex"
          },
          {
            "label": "review-spec",
            "startMs": 1793101198000,
            "tool": "codex"
          }
        ],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files"
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000
          },
          {
            "name": "review",
            "state": "running",
            "startMs": 1793101198000,
            "endMs": null,
            "marks": {
              "done": 1,
              "total": 3
            }
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Plan",
        "stage": "waiting",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "waits for #824",
        "running": [],
        "steps": [
          {
            "name": "waited",
            "state": "waiting",
            "startMs": 1793100820000,
            "endMs": null,
            "note": "#824"
          }
        ],
        "diff": ""
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": null,
    "log": [
      "11:32:32 run 20261027-113232: 4 ticket(s)",
      "11:33:40 #827: waits for #824",
      "11:39:58 #824 review-spec (codex)",
      "11:39:58 #824 review-correctness (codex)"
    ],
    "writtenAtMs": 1793101860000,
    "pid": 4242,
    "countsText": "1 ready · 1 deferred",
    "livenessLabel": "quiet for 11m (agents may still be working)",
    "quietMinutes": 11
  },
  "streams": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "running",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101199000,
    "finishedMs": null,
    "nowMs": 1793101200000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 4,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 3
      },
      {
        "name": "Review",
        "done": 1,
        "total": 3
      },
      {
        "name": "Handoff",
        "done": 1,
        "total": 3
      }
    ],
    "progress": {
      "done": 7,
      "total": 12
    },
    "counts": {
      "ready": 1,
      "needsHuman": 0,
      "deferred": 1
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Review",
        "stage": "review-spec",
        "status": "",
        "rounds": 1,
        "risk": "high",
        "why": "",
        "running": [
          {
            "label": "review-correctness",
            "startMs": 1793101198000,
            "tool": "codex",
            "action": "answering"
          },
          {
            "label": "review-spec",
            "startMs": 1793101198000,
            "tool": "claude",
            "model": "claude-haiku-5-5",
            "action": "answering",
            "contextTokens": 28246
          }
        ],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files"
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000
          },
          {
            "name": "review",
            "state": "running",
            "startMs": 1793101198000,
            "endMs": null,
            "marks": {
              "done": 1,
              "total": 3
            }
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Build",
        "stage": "implement",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [
          {
            "label": "implement",
            "startMs": 1793101021000,
            "tool": "cursor",
            "model": "Grok 4.7 256K High Fast",
            "action": "$ git ls-files"
          }
        ],
        "steps": [
          {
            "name": "waited",
            "state": "done",
            "startMs": 1793100820000,
            "endMs": 1793100961000,
            "note": "#824"
          },
          {
            "name": "re-plan",
            "state": "done",
            "startMs": 1793100961000,
            "endMs": 1793101020000
          },
          {
            "name": "implement",
            "state": "running",
            "startMs": 1793101021000,
            "endMs": null
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": null,
    "log": [
      "11:32:32 run 20261027-113232: 4 ticket(s)",
      "11:33:40 #827: waits for #824",
      "11:39:58 #824 review-spec (codex)",
      "11:39:58 #824 review-correctness (codex)"
    ],
    "writtenAtMs": 1793101200000,
    "pid": 4242,
    "countsText": "1 ready · 1 deferred",
    "livenessLabel": "running"
  },
  "history": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "running",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793101198000,
    "finishedMs": null,
    "nowMs": 1793101200000,
    "tools": "default=claude review=codex",
    "phases": [
      {
        "name": "Plan",
        "done": 3,
        "total": 4
      },
      {
        "name": "Build",
        "done": 2,
        "total": 2
      },
      {
        "name": "Review",
        "done": 1,
        "total": 2
      },
      {
        "name": "Handoff",
        "done": 1,
        "total": 2
      }
    ],
    "progress": {
      "done": 6,
      "total": 12
    },
    "counts": {
      "ready": 1,
      "needsHuman": 0,
      "deferred": 1
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Review",
        "stage": "review-spec",
        "status": "",
        "rounds": 1,
        "risk": "high",
        "why": "",
        "running": [
          {
            "label": "review-correctness",
            "startMs": 1793101198000,
            "tool": "codex"
          },
          {
            "label": "review-spec",
            "startMs": 1793101198000,
            "tool": "codex"
          }
        ],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000,
            "result": "3 files"
          },
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793101080000
          },
          {
            "name": "review",
            "state": "running",
            "startMs": 1793101198000,
            "endMs": null,
            "marks": {
              "done": 1,
              "total": 3
            }
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "phase": "Done",
        "stage": "done",
        "status": "ready",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "implement",
            "state": "done",
            "startMs": 1793100821000,
            "endMs": 1793100960000
          }
        ],
        "diff": ""
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "phase": "Done",
        "stage": "done",
        "status": "deferred",
        "rounds": 0,
        "risk": "normal",
        "why": "overlaps #824 on runs.ts",
        "running": [],
        "steps": [],
        "diff": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "phase": "Plan",
        "stage": "waiting",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "waits for #824",
        "running": [],
        "steps": [
          {
            "name": "waited",
            "state": "waiting",
            "startMs": 1793100820000,
            "endMs": null,
            "note": "#824"
          }
        ],
        "diff": ""
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": 390000,
    "log": [
      "11:32:32 run 20261027-113232: 4 ticket(s)",
      "11:33:40 #827: waits for #824",
      "11:39:58 #824 review-spec (codex)",
      "11:39:58 #824 review-correctness (codex)"
    ],
    "writtenAtMs": 1793101200000,
    "pid": 4242,
    "countsText": "1 ready · 1 deferred",
    "livenessLabel": "running"
  },
  "legacy": {
    "shape": "run-snapshot-1",
    "runId": "20261027-113232",
    "liveness": "stopped",
    "planOnly": false,
    "startedMs": 1793100752000,
    "lastChangeMs": 1793100821000,
    "finishedMs": null,
    "nowMs": 1793100821000,
    "tools": "default=claude",
    "phases": [
      {
        "name": "Plan",
        "done": 1,
        "total": 1
      },
      {
        "name": "Build",
        "done": 0,
        "total": 1
      },
      {
        "name": "Review",
        "done": 0,
        "total": 1
      },
      {
        "name": "Handoff",
        "done": 0,
        "total": 1
      }
    ],
    "progress": {
      "done": 1,
      "total": 4
    },
    "counts": {
      "ready": 0,
      "needsHuman": 0,
      "deferred": 0
    },
    "tickets": [
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "phase": "Build",
        "stage": "implement",
        "status": "",
        "rounds": 0,
        "risk": "normal",
        "why": "",
        "running": [],
        "steps": [
          {
            "name": "plan",
            "state": "done",
            "startMs": 1793100752000,
            "endMs": 1793100820000
          },
          {
            "name": "implement",
            "state": "failed",
            "startMs": 1793100821000,
            "endMs": 1793100821000
          }
        ],
        "diff": "3 files +120 −4, 1 new"
      }
    ],
    "usage": {
      "tokens": 0,
      "costUsd": null,
      "agents": 0
    },
    "estimateMs": null,
    "log": [
      "11:32:32 run 20261027-113232: 1 ticket(s)",
      "11:33:41 #824 implement (claude)"
    ],
    "writtenAtMs": 1793104200000,
    "countsText": "",
    "livenessLabel": "stopped · resume: supersprint.py run --resume 20261027-113232 --detach"
  }
}
