import sys
import io
import json
import traceback

sys.stdin = io.TextIOWrapper(sys.stdin.buffer, encoding='utf-8', newline='\n')
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', newline='\n', line_buffering=True)

MARKER = '\x1e__ANY__\t'


def _send(obj):
    sys.stdout.write(MARKER + json.dumps(obj) + '\n')
    sys.stdout.flush()


def _recv():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    line = line.rstrip('\n')
    if not line.startswith(MARKER):
        _send({'op': 'error', 'msg': f'py client: expected protocol, got {line!r}'})
        sys.exit(1)
    return json.loads(line[len(MARKER):])


def _assert_shareable(v, path='$'):
    if v is None or isinstance(v, bool) or isinstance(v, (int, float, str)):
        return
    if isinstance(v, list) or isinstance(v, tuple):
        for i, x in enumerate(v):
            _assert_shareable(x, f'{path}[{i}]')
        return
    if isinstance(v, dict):
        for k, x in v.items():
            if not isinstance(k, str):
                raise TypeError(f'cannot share dict with non-string key at {path} — JSON requires string keys')
            _assert_shareable(x, f'{path}.{k}')
        return
    raise TypeError(
        f'cannot share {type(v).__name__} at {path} — only scalars, lists, and dicts of same cross language boundaries'
    )


def share(k, v):
    _assert_shareable(v, k)
    # tuples become lists through json — that's intentional, JS has no tuple
    _send({'op': 'set', 'k': k, 'v': v})


def shared(k):
    _send({'op': 'get', 'k': k})
    resp = _recv()
    if resp.get('error'):
        raise RuntimeError(resp['error'])
    return resp.get('v')


_RESERVED = {'share', 'shared', '_AnycodeGlobals'}


class _AnycodeGlobals(dict):
    """Globals dict for user code.

    - Missing reads fall through to the shared store, so bare names declared
      in another language block resolve naturally.
    - Top-level assignments auto-publish to the store if the value is
      JSON-shareable. Unshareable values (functions, class instances, etc.)
      stay local — they do not raise, so user code can freely use local
      helpers.
    """

    def __missing__(self, key):
        # Dunder lookups (__builtins__, __name__, etc.) must stay local.
        if key.startswith('_'):
            raise KeyError(key)
        _send({'op': 'get', 'k': key})
        resp = _recv()
        if resp.get('error'):
            raise KeyError(key)  # exec turns KeyError into NameError
        return resp.get('v')

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        if not isinstance(key, str) or key.startswith('_') or key in _RESERVED:
            return
        try:
            _assert_shareable(value, key)
        except TypeError:
            return  # not shareable: keep it local, no error
        _send({'op': 'set', 'k': key, 'v': value})


_globals = _AnycodeGlobals()
_globals['__name__'] = '__anycode__'
_globals['__builtins__'] = __builtins__
_globals['share'] = share
_globals['shared'] = shared


def _main():
    while True:
        msg = _recv()
        op = msg.get('op')
        if op == 'exec':
            try:
                code = msg['code']
                exec(compile(code, '<anycode:py>', 'exec'), _globals)
                _send({'op': 'done'})
            except BaseException:
                _send({'op': 'error', 'msg': traceback.format_exc()})
        elif op == 'bye':
            sys.exit(0)
        else:
            _send({'op': 'error', 'msg': f'unknown op {op}'})


if __name__ == '__main__':
    _main()
