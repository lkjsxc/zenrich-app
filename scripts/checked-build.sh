# Keep raw tool output off the public job log. Print only the failed step,
# the exit code and any categories that need review.
set -euo pipefail
checked() {
  local log status=0
  log=$(mktemp) || return 1
  printf 'Running %s\n' "$*"
  "$@" >"$log" 2>&1 || status=$?
  if (( status != 0 )); then
    # Only fixed diagnostic labels and compiler codes can reach the log.
    if [[ ${2-} == scripts/check-package.py && ( ${3-} == *.AppImage || ${3-} == *.deb ) ]]; then
      grep -aEx 'Distribution scan status -?[0-9]{1,3}|Scan input (symlink|AppImage|file)' "$log" || true
      grep -aEo '^(zipfile\.BadZipFile|tarfile\.(ReadError|StreamError|CompressionError)|lzma\.LZMAError|zlib\.error|struct\.error|MemoryError|OSError|FileNotFoundError|PermissionError|UnicodeEncodeError|UnicodeDecodeError|RuntimeError|EOFError|RecursionError|IsADirectoryError|NotADirectoryError|NotImplementedError|KeyError|OverflowError)(:|$)|Archive nesting limit|^Review required before upload|SIGKILL|SIGSEGV|SIGABRT' "$log" | sort -u || true
    fi
    grep -aEo 'error (TS|E)[0-9]{4,5}|No space left on device|No matching distribution found|No such file or directory|Permission denied|ModuleNotFoundError|HTTP Error [0-9]{3}|checksum mismatch|Missing input|path category (libgtk-3\.so\.0|AppRun|Python|METADATA|FFMPEG-BUILD\.txt|OPENCV-BUILD\.txt|Zenrich|zenrich-host|zenrich|ffmpeg|\.(AppImage|deb|dylib|so|pyc|txt|json|md|js|zip)|libgtk-|libwebkit|libjavascriptcore|libglib-|libpython|WebKit|ELF-library|ELF|other)|local helper missing|local helper notices missing|missing or different from the source|AppImage extraction failed|CalledProcessError|TimeoutExpired|AssertionError|FIXTURE FAIL: (remote IPC denial failed|embedded tab bounds|embedded tab resize|local collection failed|navigation failed|back failed|forward failed|blocked link navigated|save panel|page visible|Ctrl[+]T|Ctrl[+]W|seed lecture|chapter page|study panel|study run|study page|finished study panel|transcript helper|fixture wait timeout)|browser distribution|home directory|local machine|private filename|private key|access token|signed URL|Build failed|out of memory' "$log" | sort -u || true
  fi
  python scripts/check-distribution.py "$log" || status=1
  rm -f "$log"
  if (( status != 0 )); then
    printf 'Build step failed (%d).\n' "$status"
    return "$status"
  fi
}
