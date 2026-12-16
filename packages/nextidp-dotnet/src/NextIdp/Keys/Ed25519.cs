using Microsoft.IdentityModel.Tokens;
using Org.BouncyCastle.Math.EC.Rfc8032;

namespace NextIdp.Keys;

/// <summary>
/// An Ed25519 public key (RFC 8037), for the JWS algorithm <c>Ed25519</c> (RFC 9864). Neither .NET
/// nor IdentityModel verifies Ed25519 yet, so BouncyCastle does, through <see cref="Ed25519CryptoProvider"/>.
/// </summary>
internal sealed class Ed25519SecurityKey : AsymmetricSecurityKey
{
    public const string Algorithm = "Ed25519";

    public Ed25519SecurityKey(byte[] publicKey, string? keyId)
    {
        if (publicKey.Length != Ed25519.PublicKeySize)
        {
            throw new ArgumentException("An Ed25519 public key is 32 bytes.", nameof(publicKey));
        }

        PublicKey = publicKey;
        KeyId = keyId;
    }

    public byte[] PublicKey { get; }

    [Obsolete("HasPrivateKey is obsolete in IdentityModel; use PrivateKeyStatus.")]
    public override bool HasPrivateKey => false;

    public override PrivateKeyStatus PrivateKeyStatus => PrivateKeyStatus.DoesNotExist;

    public override int KeySize => 256;
}

/// <summary>Verifies Ed25519 signatures for IdentityModel; it never signs.</summary>
internal sealed class Ed25519CryptoProvider : ICryptoProvider
{
    public static CryptoProviderFactory Factory { get; } = new() { CustomCryptoProvider = new Ed25519CryptoProvider() };

    public bool IsSupportedAlgorithm(string algorithm, params object[] args) =>
        algorithm == Ed25519SecurityKey.Algorithm && args is [Ed25519SecurityKey, ..];

    public object Create(string algorithm, params object[] args) =>
        IsSupportedAlgorithm(algorithm, args)
            ? new Ed25519SignatureProvider((Ed25519SecurityKey)args[0])
            : throw new NotSupportedException($"Only {Ed25519SecurityKey.Algorithm} is supported here.");

    public void Release(object cryptoInstance)
    {
        if (cryptoInstance is IDisposable disposable)
        {
            disposable.Dispose();
        }
    }
}

internal sealed class Ed25519SignatureProvider(Ed25519SecurityKey key)
    : SignatureProvider(key, Ed25519SecurityKey.Algorithm)
{
    public override byte[] Sign(byte[] input) =>
        throw new NotSupportedException("nextidp only verifies Ed25519 signatures.");

    public override bool Verify(byte[] input, byte[] signature) =>
        Verify(input, 0, input.Length, signature, 0, signature.Length);

    public override bool Verify(byte[] input, int inputOffset, int inputLength, byte[] signature, int signatureOffset, int signatureLength) =>
        signatureLength == Ed25519.SignatureSize
        && Ed25519.Verify(signature, signatureOffset, key.PublicKey, 0, input, inputOffset, inputLength);

    protected override void Dispose(bool disposing)
    {
    }
}
