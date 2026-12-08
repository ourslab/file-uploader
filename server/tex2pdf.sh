#!/bin/sh
# Compile a LaTeX file to PDF:  tex2pdf.sh ENGINE FILE.tex
# Run in the folder of FILE.tex. The output of the commands goes to <stem>.out.txt,
# which the LaTeX editor shows as the log. Exit status 0 when every step succeeded.
#
#   platex-dvipdfmx   platex twice, then dvipdfmx (default)
#   uplatex-dvipdfmx  uplatex twice, then dvipdfmx
#   pdflatex | lualatex | xelatex   twice
#
# LaTeX runs twice so that references and the table of contents are resolved. Only the
# last pass is kept in the log (the first one always warns about undefined references),
# unless the first pass fails, in which case its errors are what matters.
engine="$1"
src="$2"
stem="${src%.tex}"
out="$stem.out.txt"
pass1="$stem.pass1.txt"
opts="-interaction=nonstopmode"

# The server may run with a minimal PATH; add TeX Live (newest year first).
for d in /usr/local/texlive/*/bin/*; do
  [ -d "$d" ] && PATH="$d:$PATH"
done
PATH="$PATH:/Library/TeX/texbin"
export PATH

# run LOG COMMAND...: append the command and its output to LOG, with a time limit.
run() {
  log="$1"
  shift
  printf '$ %s\n' "$*" >> "$log"
  timeout 300 "$@" < /dev/null >> "$log" 2>&1
  status=$?
  if [ $status -eq 124 ]; then
    printf '\n! Timed out after 300 seconds.\n' >> "$log"
  fi
  return $status
}
# latex_twice COMMAND: two passes; the status is the one of the last pass run.
latex_twice() {
  : > "$pass1"
  if run "$pass1" "$1" $opts "$src"; then
    rm -f "$pass1"
    run "$out" "$1" $opts "$src"
  else
    status=$?
    cat "$pass1" >> "$out"
    rm -f "$pass1"
    return $status
  fi
}

: > "$out"
case "$engine" in
  platex-dvipdfmx | uplatex-dvipdfmx)
    latex_twice "${engine%-dvipdfmx}"
    result=$?
    # Convert even after LaTeX errors when a DVI was written, so the preview updates.
    if [ -f "$stem.dvi" ]; then
      run "$out" dvipdfmx "$stem.dvi" || result=1
    else
      result=1
    fi
    exit $result
    ;;
  pdflatex | lualatex | xelatex)
    latex_twice "$engine"
    exit $?
    ;;
  *)
    printf '! Unknown engine: %s\n' "$engine" >> "$out"
    exit 2
    ;;
esac
