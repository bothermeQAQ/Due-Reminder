"""Reject device distribution builds that would send students to their own phone."""
import ipaddress
import os
import sys
from urllib.parse import urlsplit


def valid_server(address):
    try:
        url = urlsplit(address)
        host = (url.hostname or "").rstrip(".").lower()
        port = url.port  # Reject malformed or out-of-range ports.
        if (url.scheme != "https" or not host or url.username is not None
                or url.password is not None or url.query or url.fragment
                or url.path not in ("", "/") or port == 0
                or any(char.isspace() for char in address)):
            return False
        try:
            return ipaddress.ip_address(host).is_global
        except ValueError:
            return "." in host and not host.endswith((".localhost", ".local")) and not host.replace(".", "").isdigit()
    except ValueError:
        return False


if __name__ == "__main__":
    if not valid_server(os.environ.get("DR_SERVER_URL", "")):
        sys.exit("error: Set DR_SERVER_URL to the public HTTPS origin of your Due Reminder server for this Release build.")
