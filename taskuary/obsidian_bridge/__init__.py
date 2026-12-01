"""Optional, local-only Obsidian export support.

Importing this package does not touch the filesystem, database, network, or
background workers. The host explicitly constructs and starts
``service.ExportService`` only for an enabled, non-demo connection.
"""
