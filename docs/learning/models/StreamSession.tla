--------------------------- MODULE StreamSession ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS MaxGeneration, FenceStale
VARIABLES generation, owner, pending, visible, staleAccepted
vars == <<generation, owner, pending, visible, staleAccepted>>
Generations == 1..MaxGeneration

Init == /\ generation = 0
        /\ owner = 0
        /\ pending = {}
        /\ visible = {}
        /\ staleAccepted = FALSE

Start == /\ generation < MaxGeneration
         /\ generation' = generation + 1
         /\ owner' = generation'
         /\ visible' = {}
         /\ UNCHANGED <<pending, staleAccepted>>

Cancel == /\ owner # 0
          /\ owner' = 0
          /\ visible' = {}
          /\ UNCHANGED <<generation, pending, staleAccepted>>

Queue == /\ owner # 0
         /\ owner \notin pending
         /\ pending' = pending \cup {owner}
         /\ UNCHANGED <<generation, owner, visible, staleAccepted>>

Deliver(g) == /\ g \in pending
              /\ pending' = pending \ {g}
              /\ IF (~FenceStale \/ owner = g)
                    THEN /\ visible' = visible \cup {g}
                         /\ staleAccepted' = (staleAccepted \/ (owner # g))
                    ELSE UNCHANGED <<visible, staleAccepted>>
              /\ UNCHANGED <<generation, owner>>

Next == Start \/ Cancel \/ Queue \/ (\E g \in Generations : Deliver(g))
Spec == Init /\ [][Next]_vars
TypeOK == /\ generation \in 0..MaxGeneration
          /\ owner \in 0..generation
          /\ pending \subseteq 1..generation
          /\ visible \subseteq 1..generation
          /\ staleAccepted \in BOOLEAN
NoStale == ~staleAccepted
CurrentVisible == IF owner = 0 THEN visible = {} ELSE visible \subseteq {owner}
=============================================================================
