---- MODULE AgentRun ----
EXTENDS Naturals
CONSTANT Budget
VARIABLES phase, spent, approved, dispatches, unapproved
vars == <<phase, spent, approved, dispatches, unapproved>>

Init == /\ phase = "idle" /\ spent = 0 /\ approved = FALSE
        /\ dispatches = 0 /\ unapproved = FALSE

Ask == /\ phase = "idle" /\ spent < Budget
       /\ phase' = "waiting"
       /\ UNCHANGED <<spent, approved, dispatches, unapproved>>

Approve == /\ phase = "waiting"
           /\ phase' = "ready" /\ approved' = TRUE
           /\ UNCHANGED <<spent, dispatches, unapproved>>

Dispatch == /\ phase = "ready" /\ approved /\ spent < Budget
            /\ phase' = "active" /\ spent' = spent + 1
            /\ dispatches' = dispatches + 1 /\ unapproved' = (unapproved \/ ~approved)
            /\ approved' = FALSE

Finish == /\ phase = "active" /\ phase' = "idle"
          /\ UNCHANGED <<spent, approved, dispatches, unapproved>>

Cancel == /\ phase # "cancelled" /\ phase' = "cancelled" /\ approved' = FALSE
          /\ UNCHANGED <<spent, dispatches, unapproved>>

Spec == Init /\ [][Ask \/ Approve \/ Dispatch \/ Finish \/ Cancel]_vars
TypeOK == /\ phase \in {"idle", "waiting", "ready", "active", "cancelled"}
          /\ spent \in Nat /\ dispatches \in Nat
          /\ approved \in BOOLEAN /\ unapproved \in BOOLEAN
Safe == /\ spent <= Budget /\ dispatches = spent /\ unapproved = FALSE
        /\ (phase = "cancelled" => ~approved)
====
