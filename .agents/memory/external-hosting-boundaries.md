---
name: External hosting boundaries
description: Portability limits for Replit-managed Clerk and App Storage.
---

Replit-managed Clerk and App Storage cannot be used directly by an app deployed outside Replit. Treat authentication and object storage as separate migrations; copying environment-variable names or a database URL does not make these managed services portable.

**Why:** Official Replit documentation and the Mallorca deployment audit confirmed that the Clerk tenant is Replit-managed and App Storage access depends on a Replit sidecar.

**How to apply:** Before routing external traffic, provision an independent Clerk instance and plan user handling, then implement an external object-storage adapter and an approved transfer for existing files.
