"""Split an existing Git text diff without changing any byte, including NUL."""
from pathlib import Path
import sys


def split_diff(source_path: str, destination: str) -> int:
    count = 0
    output = None
    try:
        with open(source_path, "rb") as source:
            for line in source:
                if line.startswith(b"diff --git "):
                    if output is not None:
                        output.close()
                    count += 1
                    output = open(Path(destination) / f"file-{count:06d}.diff", "wb")
                if output is None:
                    raise ValueError("diff_format_invalid")
                output.write(line)
    finally:
        if output is not None:
            output.close()
    return count


if __name__ == "__main__":
    print(split_diff(sys.argv[1], sys.argv[2]))
