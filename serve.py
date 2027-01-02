"""Serve the built ElectrodeDraft site. Needs only Python 3.8 or later, no packages."""

import argparse
import errno
import functools
import http.server
import socket
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent / "dist"


class Handler(http.server.SimpleHTTPRequestHandler):
    # Set explicitly: Python otherwise reads the types from the Windows registry, where other
    # programs may have registered .js as text/plain, which browsers refuse to run.
    extensions_map = {
        "": "application/octet-stream",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
    }

    def end_headers(self):
        # Browsers check for a new version on every load, so an update shows at once.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)
        return None


class Server(http.server.ThreadingHTTPServer):
    # On Windows, address reuse would let two servers share one port without an error.
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self):
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def port_number(text):
    port = int(text)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("the port must be between 1 and 65535")
    return port


def lan_addresses():
    """IPv4 addresses of this computer, the one on the default route first."""
    found = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))  # Selects a route only; UDP connect sends nothing.
            found.append(probe.getsockname()[0])
    except OSError:
        pass
    try:
        found += socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        pass
    return [a for a in dict.fromkeys(found) if not a.startswith(("127.", "169.254."))]


def main():
    parser = argparse.ArgumentParser(description="Serve ElectrodeDraft with Python only.")
    parser.add_argument("-p", "--port", type=port_number, default=8000, help="port to listen on (default: 8000)")
    where = parser.add_mutually_exclusive_group()
    where.add_argument("--lan", action="store_true", help="let other computers on the network connect")
    where.add_argument("--host", default="127.0.0.1", help="IPv4 address to listen on (default: 127.0.0.1, this computer only)")
    args = parser.parse_args()
    host = "0.0.0.0" if args.lan else args.host

    if not (SITE / "index.html").is_file():
        sys.exit(f"Error: {SITE} does not contain the built site. Get the complete repository again.")

    try:
        server = Server((host, args.port), functools.partial(Handler, directory=str(SITE)))
    except OSError as error:
        if error.errno in (errno.EADDRINUSE, errno.EACCES):
            sys.exit(f"Error: port {args.port} is in use or reserved. Choose another one, for example --port {8080 if args.port != 8080 else 8090}.")
        sys.exit(f"Error: cannot listen on {host}:{args.port}: {error}")

    with server:
        if host == "0.0.0.0":
            print(f"This computer:   http://localhost:{args.port}/")
            for address in lan_addresses():
                print(f"Other computers: http://{address}:{args.port}/")
        else:
            print(f"ElectrodeDraft: http://{'localhost' if host == '127.0.0.1' else host}:{args.port}/")
        print("Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("Stopped.")


if __name__ == "__main__":
    main()
