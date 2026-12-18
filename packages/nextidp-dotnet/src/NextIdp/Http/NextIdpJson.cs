using System.Text.Json.Serialization;

namespace NextIdp.Http;

[JsonSerializable(typeof(string?[]))]
internal sealed partial class NextIdpJson : JsonSerializerContext;
