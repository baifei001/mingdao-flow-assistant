# Browser-only distribution

## Goal

Users load the unpacked extension, open their HAP workflow designer, and approve
access to that site. No Node, CLI, localhost server, credentials pasted into the
extension, or environment profile is required.

## Connection

- Install opens a bundled welcome page. Opening the panel also shows the connection
  guide when the current site is not authorized.
- Optional site permissions are requested from an explicit button click for the
  current HTTP/HTTPS origin only. Denying access leaves the guide usable.
- A fixed script executed in the HAP page's MAIN world uses the designer's own
  `mdyAPI` and workflow server configuration. Credentials remain in the page.
- Only enumerated read/add/save operations are supported. No arbitrary endpoint,
  executable script string, publish, delete, or run operation is exposed.
- Missing page APIs or rejected login produces a visible reconnect/login message.

## Workflow operations

The background worker reads process, topology and node details, then returns a
snapshot bundle to the existing planner. Reads are pinned to the authorized tab
and origin. Switching to another workflow invalidates the preview.

Writes require a fresh candidate generated from browser snapshots and the user's
confirmation in the panel. Before modifying anything the worker re-reads both
workflows, checks the preview for changes, validates supported node configuration,
and stores a local backup and operation journal. New nodes are identified by
topology differences rather than guessed response IDs. All nodes are created
before configuration references are resolved. Failure returns partial results and
prevents a blind retry. No publish is performed.

The current supported write surface remains a single chain of data/multi-record
nodes; this task does not silently add branch or nested-process write support.

## Distribution and validation

The release ZIP contains only extension runtime files and a short installation
guide; no profiles, logs, local backups, Python or Node tooling. Automated tests
cover page API dispatch, optional permission denial, origin changes, authentication
failure, snapshot reads, and confirmation/write rejection. Browser UI verification
uses controlled HAP-shaped data without submitting changes to a real HAP flow.

Private deployments use their own page configuration; versions without compatible
designer APIs fail with an explicit compatibility message. Such versions are not
claimed to be universally compatible.
