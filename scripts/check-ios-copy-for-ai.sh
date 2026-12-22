#!/bin/sh
# Builds the iOS app's Copy for AI module for this Mac and checks it against the prompts the web
# module saved (tests/fixtures/copy-for-ai.json). Run from the repository root.
set -e
out="${TMPDIR:-/tmp}/dr-copy-for-ai-check"
swiftc -O -o "$out" \
  ios/DueReminder/Core/Models.swift \
  ios/DueReminder/Core/TaskRules.swift \
  ios/DueReminder/Core/CopyForAI.swift \
  ios/Checks/CopyForAI/main.swift
"$out" tests/fixtures/copy-for-ai.json
