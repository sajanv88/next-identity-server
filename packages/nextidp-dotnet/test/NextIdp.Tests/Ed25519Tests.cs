using NextIdp.Keys;

namespace NextIdp.Tests;

public sealed class Ed25519Tests
{
    private static readonly byte[] PublicKey = Convert.FromHexString("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");

    private static readonly byte[] Signature = Convert.FromHexString(
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");

    [Fact]
    public void Verifies_RFC_8032_test_vector_1()
    {
        using var provider = new Ed25519SignatureProvider(new Ed25519SecurityKey(PublicKey, "e1"));

        Assert.True(provider.Verify([], Signature));
    }

    [Fact]
    public void Refuses_a_changed_message_or_signature()
    {
        using var provider = new Ed25519SignatureProvider(new Ed25519SecurityKey(PublicKey, "e1"));
        var changed = (byte[])Signature.Clone();
        changed[0] ^= 1;

        Assert.False(provider.Verify([0x72], Signature));
        Assert.False(provider.Verify([], changed));
        Assert.False(provider.Verify([], Signature[..63]));
    }

    [Fact]
    public void Only_verifies()
    {
        using var provider = new Ed25519SignatureProvider(new Ed25519SecurityKey(PublicKey, "e1"));

        Assert.Throws<NotSupportedException>(() => provider.Sign([1]));
        Assert.Throws<ArgumentException>(() => new Ed25519SecurityKey(new byte[31], "e1"));
    }
}
