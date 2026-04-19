# anycode

Write multiple languages in the same file and share variables and states between them.

Read data in javascript, process it in python and then use C# LINQ queries. 


```html
<js>
const users = ["alice", "bob", "charlie"];
</js>

<py>
lengths = [len(u) for u in users]   # `users` auto-resolved
greeting = f"hi {len(users)} users"
</py>

<cs>
var ls = Shared<int[]>("lengths");
var total = ls.Sum();
Console.WriteLine($"[cs] total={total}");
Share("cs_stats", new { total, len = ls.Length });
</cs>

<js>
console.log(greeting, cs_stats);    // `greeting`, `cs_stats` auto-resolved
</js>
```

## Status

This is a prototype. Currently JS, Python and C# is supported. Limited support for variable sharing and many footguns. But it works somewhat.

## Running it

```
node bin/anycode.js examples/hello.any
```

On first use of each language block, anycode downloads a pinned portable runtime into `~/.anycode/runtimes/`:

- Node 22.14.0 (~190 MB)
- Python 3.12.8 via `python-build-standalone` (~250 MB)
- .NET 9.0 SDK + `dotnet-script` (~220 MB)

System `node` / `python3` / `dotnet` are **not** used.

## How interop works

Every block runs in a real subprocess of its language. Cross-block values go through a JSON-over-pipes protocol to a shared key/value store on the Node host.

Only JSON-safe values cross block boundaries: scalars, arrays/lists, plain objects/dicts, and nested combinations of those.
