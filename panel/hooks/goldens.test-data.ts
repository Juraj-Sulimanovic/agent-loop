// The run model's golden files, for the panel's tests: the test kit imports only code. GOLDEN
// is the snapshots (tests/golden/snapshot), DETAIL what `supersprint.py detail` prints
// (tests/golden/detail) and FACTORY what `supersprint.py factory` prints (tests/golden/factory).
// Written with the goldens by `UPDATE_GOLDEN=1 python3 -m unittest tests.test_detail
// tests.test_factory tests.test_runmodel` (the run model last), and checked against them there.
// The commands print more than the panel keeps (a ticket's full diff and PR, the factory's errors).
// Do not edit by hand.

import type { Detail, Factory, Snapshot } from '../types'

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

export const DETAIL: Record<string, Detail & { diff?: string; pr?: string }> = {
  "claude-agent": {
    "kind": "agent",
    "id": "824",
    "ref": "#824",
    "label": "review-spec",
    "state": "running",
    "startMs": 1793101198000,
    "endMs": null,
    "tool": "claude",
    "model": "claude-haiku-5-5",
    "prompt": "x",
    "promptLines": 1,
    "feed": [
      {
        "kind": "tool",
        "text": "Bash git ls-files"
      },
      {
        "kind": "result",
        "text": "answering"
      },
      {
        "kind": "result",
        "text": "answered"
      }
    ],
    "answer": null,
    "usage": null
  },
  "codex-agent": {
    "kind": "agent",
    "id": "824",
    "ref": "#824",
    "label": "review-correctness",
    "state": "running",
    "startMs": 1793101198000,
    "endMs": null,
    "tool": "codex",
    "prompt": "x",
    "promptLines": 1,
    "feed": [
      {
        "kind": "tool",
        "text": "$ git ls-files"
      },
      {
        "kind": "text",
        "text": "{\"files\":[\"a.py\"],\"note\":null}"
      }
    ],
    "answer": null,
    "usage": null
  },
  "cursor-agent": {
    "kind": "agent",
    "id": "827",
    "ref": "#827",
    "label": "implement",
    "state": "running",
    "startMs": 1793101021000,
    "endMs": null,
    "tool": "cursor",
    "model": "Grok 4.7 256K High Fast",
    "prompt": "x",
    "promptLines": 1,
    "feed": [
      {
        "kind": "text",
        "text": "I'll list the files Git is tracking and leave the repo unchanged."
      },
      {
        "kind": "tool",
        "text": "$ git ls-files"
      },
      {
        "kind": "text",
        "text": "This repo tracks one file, `a.py` (staged on `main`, with no commits yet). {\"files\": [\"a.py\"], \"note\": null}"
      },
      {
        "kind": "result",
        "text": "answered"
      }
    ],
    "answer": null,
    "usage": null
  },
  "failed-agent": {
    "kind": "agent",
    "id": "824",
    "ref": "#824",
    "label": "handoff2",
    "state": "failed",
    "startMs": 1793101200000,
    "endMs": 1793101200000,
    "prompt": "x",
    "promptLines": 1,
    "feed": [],
    "answer": null,
    "usage": null,
    "reason": "claude exited 1: overloaded"
  },
  "finished-agent": {
    "kind": "agent",
    "id": "824",
    "ref": "#824",
    "label": "review-standards",
    "state": "done",
    "startMs": 1793101198000,
    "endMs": 1793101199000,
    "tool": "codex",
    "model": "gpt-5",
    "prompt": "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\nline 12\nline 13\nline 14\nline 15\nline 16\nline 17\nline 18\nline 19\nline 20\nline 21\nline 22\nline 23\nline 24\nline 25\nline 26\nline 27\nline 28\nline 29\nline 30\nline 31\nline 32\nline 33\nline 34\nline 35\nline 36\nline 37\nline 38\nline 39\nline 40\nline 41\nline 42\nline 43\nline 44\nline 45",
    "promptLines": 45,
    "feed": [],
    "answer": "{\n  \"findings\": [\n    {\n      \"severity\": \"minor\",\n      \"issue\": \"A name reads oddly.\"\n    }\n  ]\n}",
    "usage": {
      "tokens": 32000,
      "costUsd": 0.12,
      "durationMs": 61000,
      "exitCode": 0
    }
  },
  "reviewed-ticket": {
    "kind": "ticket",
    "id": "824",
    "ref": "#824",
    "name": "Show runs without reading their payload",
    "plan": {
      "summary": "Read only the run headers.",
      "files": [
        "runs.ts",
        "api.ts"
      ]
    },
    "rounds": [
      {
        "round": 0,
        "findings": [
          {
            "severity": "minor",
            "file": "api.ts",
            "line": 3,
            "issue": "A name reads oddly.",
            "lens": "standards",
            "verified": false,
            "refuted": false
          },
          {
            "severity": "major",
            "file": "runs.ts",
            "line": 12,
            "issue": "The payload is still read for archived runs.",
            "lens": "correctness",
            "verified": true,
            "refuted": false
          },
          {
            "severity": "blocker",
            "file": "runs.ts",
            "line": 40,
            "issue": "The cache is never cleared.",
            "lens": "correctness",
            "verified": false,
            "refuted": true
          }
        ],
        "fix": {
          "label": "fix1",
          "summary": "Archived runs now skip the payload too."
        }
      }
    ],
    "agents": [
      {
        "label": "plan",
        "state": "done",
        "startMs": 1793100752000,
        "endMs": 1793100820000
      },
      {
        "label": "implement",
        "state": "done",
        "startMs": 1793100821000,
        "endMs": 1793101080000
      },
      {
        "label": "review-correctness",
        "state": "done",
        "startMs": 1793101198000,
        "endMs": 1793101199000
      },
      {
        "label": "review-spec",
        "state": "done",
        "startMs": 1793101198000,
        "endMs": 1793101199000
      },
      {
        "label": "review-standards",
        "state": "done",
        "startMs": 1793101198000,
        "endMs": 1793101199000
      },
      {
        "label": "fix1",
        "state": "done",
        "startMs": 1793101200000,
        "endMs": 1793101260000
      },
      {
        "label": "handoff",
        "state": "done",
        "startMs": 1793101270000,
        "endMs": 1793101320000
      }
    ],
    "handoff": "## Summary\nRuns load without their payload.",
    "diffStat": " runs.ts | 12 ++++++++----\n api.ts  |  4 ++--\n 2 files changed, 10 insertions(+), 6 deletions(-)",
    "branch": "feat/824",
    "worktree": "/w/824",
    "base": "origin/main",
    "commit": "abc1234",
    "diff": "diff --git a/api.ts b/api.ts\n--- a/api.ts\n+++ b/api.ts\n@@ -1,3 +1,3 @@\n export function api() {\n-  return load(true)\n+  return load(false)\n }\n",
    "pr": "https://github.com/acme/app/pull/12"
  },
  "running-ticket": {
    "kind": "ticket",
    "id": "824",
    "ref": "#824",
    "name": "Show runs without reading their payload",
    "plan": {
      "summary": "",
      "files": [
        "runs.ts",
        "api.ts",
        "runs.test.ts"
      ]
    },
    "rounds": [],
    "agents": [
      {
        "label": "plan",
        "state": "done",
        "startMs": 1793100752000,
        "endMs": 1793100820000
      },
      {
        "label": "implement",
        "state": "done",
        "startMs": 1793100821000,
        "endMs": 1793101080000
      },
      {
        "label": "review-correctness",
        "state": "running",
        "startMs": 1793101198000,
        "endMs": null
      },
      {
        "label": "review-spec",
        "state": "running",
        "startMs": 1793101198000,
        "endMs": null
      },
      {
        "label": "review-standards",
        "state": "done",
        "startMs": 1793101198000,
        "endMs": 1793101199000
      }
    ],
    "handoff": "",
    "diffStat": " runs.ts | 12 ++++++++----\n api.ts  |  4 ++--\n 2 files changed, 10 insertions(+), 6 deletions(-)",
    "branch": "feat/824",
    "worktree": "/w/824",
    "base": "origin/main",
    "commit": "",
    "diff": "diff --git a/api.ts b/api.ts\n--- a/api.ts\n+++ b/api.ts\n@@ -1,3 +1,3 @@\n export function api() {\n-  return load(true)\n+  return load(false)\n }\n",
    "pr": ""
  }
}

export const FACTORY: Record<string, Factory & { errors: string[] }> = {
  "board": {
    "board": [
      {
        "id": "900",
        "ref": "#900",
        "name": "Ready one",
        "column": "Ready",
        "reason": ""
      },
      {
        "id": "901",
        "ref": "#901",
        "name": "Blocked one",
        "column": "Blocked",
        "reason": "waiting on #900"
      },
      {
        "id": "824",
        "ref": "#824",
        "name": "Show runs without reading their payload",
        "column": "In a run",
        "reason": ""
      },
      {
        "id": "827",
        "ref": "#827",
        "name": "Archive runs",
        "column": "In a run",
        "reason": "waits for #824"
      },
      {
        "id": "826",
        "ref": "#826",
        "name": "Export runs",
        "column": "Needs you",
        "reason": ""
      },
      {
        "id": "825",
        "ref": "#825",
        "name": "Filter runs",
        "column": "Ready to ship",
        "reason": ""
      }
    ],
    "runs": [
      {
        "id": "20261027-113232",
        "outcome": "running",
        "startedMs": 1793100752000,
        "durationMs": 448000,
        "costUsd": null,
        "tickets": 4,
        "ready": 1,
        "needsYou": 0
      },
      {
        "id": "20261027-100000",
        "outcome": "finished",
        "startedMs": 1793095200000,
        "durationMs": 1200000,
        "costUsd": 0.3,
        "tickets": 4,
        "ready": 1,
        "needsYou": 1
      }
    ],
    "ship": [
      {
        "id": "825",
        "ref": "#825",
        "title": "Filter runs",
        "commit": "filter the runs list",
        "risk": "high",
        "stack": "1 of 1",
        "pr": "",
        "status": "ready"
      },
      {
        "id": "830",
        "ref": "#830",
        "title": "Old one",
        "commit": "",
        "risk": "normal",
        "stack": "",
        "pr": "https://github.com/acme/repo/pull/12",
        "status": "shipped"
      }
    ],
    "at": 1793101200000,
    "errors": []
  }
}
