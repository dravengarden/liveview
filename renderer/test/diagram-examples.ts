const wide = Array.from({ length: 9 }, (_, i) => `  S${i}[Station ${i + 1}] -->|${i + 3} km| S${i + 1}[Station ${i + 2}]`).join("\n");
const tall = Array.from({ length: 16 }, (_, i) => `  P${i}[Step ${i + 1} of the harbour checklist] --> P${i + 1}[Step ${i + 2} of the harbour checklist]`).join("\n");

export const EXAMPLES = {
  flowchart: `flowchart TD
  A[Read the tide table] --> B{Is the water high enough?}
  B -->|Yes| C[Cast off]
  B -->|No| D[Wait an hour]
  D -.-> B
  C ==> E([Open water])
  style E fill:#d4edda,stroke:#28a745
  style D fill:#fff3cd`,
  sequence: `sequenceDiagram
  autonumber
  participant B as Boat
  participant H as Harbour
  participant L as Lock
  B->>H: Request a berth
  activate H
  H->>L: Is the lock free?
  L-->>H: In ten minutes
  alt berth free
    H-->>B: Berth 12
  else full
    H--xB: Anchor outside
  end
  deactivate H
  Note over B,H: Channel 11`,
  state: `stateDiagram-v2
  [*] --> Moored
  Moored --> Underway: cast off
  Underway --> Anchored: drop anchor
  Anchored --> Underway: weigh anchor
  Underway --> Moored: make fast
  Moored --> [*]`,
  class: `classDiagram
  class Vessel {
    +String name
    +Number draught
    +canEnter(depth) Boolean
  }
  class Ferry {
    +Number seats
  }
  class Tug
  Vessel <|-- Ferry
  Vessel <|-- Tug
  Tug --> Ferry : tows`,
  er: `erDiagram
  HARBOUR ||--o{ BERTH : has
  BERTH ||--o{ VISIT : hosts
  VESSEL ||--o{ VISIT : makes
  VESSEL {
    string name
    float draught
  }
  VISIT {
    date arrival
    date departure
  }`,
  timeline: `timeline
  title A day in the harbour
  section Morning
    6 am : First ferry : Fish market
    9 am : Lock opens
  section Evening
    6 pm : Last ferry
    9 pm : Harbour lights`,
  subgraphs: `flowchart TB
  subgraph sea[At sea]
    direction LR
    buoy[Buoy] --> channel[Channel]
  end
  subgraph port[In port]
    lock[Lock] --> basin[Inner basin]
    lock --> quay[Quay]
    subgraph shore[Ashore]
      crane[Crane] --> shed[Shed]
    end
    quay --> crane
  end
  channel --> lock
  style shore fill:#e3f2fd`,
  chinese: `flowchart TD
  A[先核对当天的潮汐表，再确认航道的最低水深与船只吃水是否匹配] --> B{水深是否足够？}
  B -->|足够，可以通行| C[通知港口调度中心，并按照指定顺序依次进入船闸]
  B -->|不够| D[在外锚地等待下一次高潮，期间保持 VHF 11 频道守听]
  D --> A
  C --> E[靠泊并完成登记手续]
  style C fill:#e1f5fe
  style D fill:#ffebee`,
  wide: `flowchart LR\n${wide}`,
  tall: `flowchart TD\n${tall}`,
  broken: `flowchart TD
  A[Unclosed label --> B{{
  B -->`,
} as const;
