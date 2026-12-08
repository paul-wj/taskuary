"""A pane's pty, made by the user its CLI runs as (terminal._RelayPty).

Inside the Windows wall an agent runs as a user of its own, and a pseudoconsole cannot be handed across that start (phase 0:
CreateProcessWithLogonW refuses one, error 87). So that user runs this, which makes the pty itself and carries it over its own pipes: the
pty's output out as bytes; in, the CLI argv as its first JSON line, then keys ["w", text] and size ["r", rows, cols]. It ends with
its CLI, and its CLI with it.
"""
import json, os, sys, threading

def argv(rows, cols) -> list: return [sys.executable, '-m', 'taskuary.ptyrelay', str(rows), str(cols)]
def line(*a) -> bytes: return (json.dumps(a) + '\n').encode()

def main(args) -> int:
    from winpty import PtyProcess
    inp, out = sys.stdin.buffer, sys.stdout.buffer
    cmd = inp.readline()
    if not cmd: return 0
    p = PtyProcess.spawn(json.loads(cmd), dimensions=(int(args[0]), int(args[1])))
    def pump():
        try:
            while True: out.write(p.read(65536).encode('utf-8', 'replace')); out.flush()
        except (EOFError, OSError): pass
        os._exit(p.exitstatus or 0)
    threading.Thread(target=pump, daemon=True).start()
    for l in inp:
        try: op, *a = json.loads(l)
        except ValueError: continue
        if op == 'w': p.write(a[0])
        elif op == 'r': p.setwinsize(*a)
    p.terminate(force=True)                     # ...its pipe closed: the pane is gone, or Taskuary is
    return 0

if __name__ == '__main__': sys.exit(main(sys.argv[1:]))
