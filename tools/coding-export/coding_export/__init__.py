# SPDX-License-Identifier: GPL-3.0-or-later
"""coding-export: the owner's psdzdata -> the coding database the MGU service reads."""
import os
import sys

EVOCODE_PATH = os.environ.get(
    "EVOCODE_PATH", os.path.join(os.path.expanduser("~"), "Documents", "Projects", "bmw-coding-app", "evocode"))
if os.path.isdir(EVOCODE_PATH) and EVOCODE_PATH not in sys.path:
    sys.path.insert(0, EVOCODE_PATH)
