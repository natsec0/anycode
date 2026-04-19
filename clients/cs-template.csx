#nullable enable

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
// @@ANYCODE_EXTRA_USINGS@@

Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = Encoding.UTF8;

const string MARKER = "\x1e__ANY__\t";

static void __Send(object obj) {
    Console.WriteLine(MARKER + JsonSerializer.Serialize(obj));
    Console.Out.Flush();
}

static JsonElement __Recv() {
    var line = Console.ReadLine();
    if (line is null) Environment.Exit(0);
    if (!line.StartsWith(MARKER)) {
        __Send(new { op = "error", msg = $"cs client: expected protocol, got {line}" });
        Environment.Exit(1);
    }
    return JsonDocument.Parse(line.Substring(MARKER.Length)).RootElement;
}

void Share(string k, object v) => __Send(new { op = "set", k, v });

T Shared<T>(string k) {
    __Send(new { op = "get", k });
    var resp = __Recv();
    if (resp.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String) {
        throw new Exception(err.GetString());
    }
    return JsonSerializer.Deserialize<T>(resp.GetProperty("v").GetRawText())!;
}

try {
    // @@ANYCODE_USER_CODE@@
    __Send(new { op = "done" });
} catch (Exception __ex) {
    __Send(new { op = "error", msg = __ex.ToString() });
}
