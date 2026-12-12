//! Persistent TLS identity for the Link v2 host.
//!
//! The certificate is generated once per installation and stored beside the
//! database. The Android client pins the SHA-256 of this leaf, so replacing the
//! file forces every paired phone to pair again. The private key never leaves
//! the application data directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;

use rand::rngs::OsRng;
use rsa::pkcs1v15::SigningKey;
use rsa::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey};
use rsa::{RsaPrivateKey, RsaPublicKey};
use sha2::{Digest, Sha256};
use signature::{SignatureEncoding, Signer};

const CERT_FILE: &str = "link-tls-cert.der";
const KEY_FILE: &str = "link-tls-key.der";
const COMMON_NAME: &str = "mausVoice Link";
const DNS_NAME: &str = "mausvoice.local";
static CRYPTO_PROVIDER: Once = Once::new();

#[derive(Clone)]
pub struct LinkTlsIdentity {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub fingerprint_sha256: String,
}

impl LinkTlsIdentity {
    pub fn load_or_create(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|err| format!("Failed to create Link data directory: {err}"))?;
        let cert_path = data_dir.join(CERT_FILE);
        let key_path = data_dir.join(KEY_FILE);
        if cert_path.is_file() && key_path.is_file() {
            let cert_der = fs::read(&cert_path)
                .map_err(|err| format!("Failed to read Link certificate: {err}"))?;
            let key_der = fs::read(&key_path)
                .map_err(|err| format!("Failed to read Link private key: {err}"))?;
            return Self::from_parts(cert_der, key_der);
        }
        let identity = Self::generate()?;
        write_private(&key_path, &identity.key_der)?;
        fs::write(&cert_path, &identity.cert_der)
            .map_err(|err| format!("Failed to persist Link certificate: {err}"))?;
        Ok(identity)
    }

    pub fn generate() -> Result<Self, String> {
        let private = RsaPrivateKey::new(&mut OsRng, 2048)
            .map_err(|err| format!("Failed to generate Link private key: {err}"))?;
        let public = RsaPublicKey::from(&private);
        let spki = public
            .to_public_key_der()
            .map_err(|err| format!("Failed to encode Link public key: {err}"))?;
        let cert_der = build_certificate(&private, spki.as_bytes())?;
        let key_der = private
            .to_pkcs8_der()
            .map_err(|err| format!("Failed to encode Link private key: {err}"))?
            .as_bytes()
            .to_vec();
        Self::from_parts(cert_der, key_der)
    }

    fn from_parts(cert_der: Vec<u8>, key_der: Vec<u8>) -> Result<Self, String> {
        let mut hasher = Sha256::new();
        hasher.update(&cert_der);
        let fingerprint_sha256 = hex::encode(hasher.finalize());
        // Fail here, not on the first phone connection, when a restored file is
        // not a usable key pair.
        let _ = RsaPrivateKey::from_pkcs8_der(&key_der)
            .map_err(|err| format!("Link private key is not valid PKCS#8: {err}"))?;
        Ok(Self {
            cert_der,
            key_der,
            fingerprint_sha256,
        })
    }

    /// TLS authenticates the desktop to the phone through leaf-certificate
    /// pinning. The phone authenticates to the desktop inside the application
    /// protocol with its per-device credential, so no client certificate is
    /// required at the TLS layer.
    pub fn server_config(&self) -> Result<rustls::ServerConfig, String> {
        install_crypto_provider();
        let certs = vec![rustls::pki_types::CertificateDer::from(
            self.cert_der.clone(),
        )];
        let key = rustls::pki_types::PrivateKeyDer::Pkcs8(
            rustls::pki_types::PrivatePkcs8KeyDer::from(self.key_der.clone()),
        );
        rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|err| format!("Failed to build Link TLS config: {err}"))
    }
}

fn install_crypto_provider() {
    CRYPTO_PROVIDER.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(path)
            .map_err(|err| format!("Failed to create Link private key: {err}"))?;
        use std::io::Write;
        file.write_all(bytes)
            .map_err(|err| format!("Failed to write Link private key: {err}"))
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes).map_err(|err| format!("Failed to write Link private key: {err}"))
    }
}

pub fn certificate_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CERT_FILE)
}

fn build_certificate(private: &RsaPrivateKey, spki: &[u8]) -> Result<Vec<u8>, String> {
    let serial = {
        let mut bytes = [0u8; 16];
        use rand::RngCore;
        OsRng.fill_bytes(&mut bytes);
        bytes[0] &= 0x7f;
        if bytes[0] == 0 {
            bytes[0] = 1;
        }
        bytes.to_vec()
    };
    let now = chrono::Utc::now();
    let not_before = (now - chrono::Duration::days(1))
        .format("%y%m%d%H%M%SZ")
        .to_string();
    let not_after = (now + chrono::Duration::days(3650))
        .format("%y%m%d%H%M%SZ")
        .to_string();
    let name = tlv(
        0x30,
        &[tlv(
            0x31,
            &tlv(
                0x30,
                &[oid(&[0x55, 0x04, 0x03]), utf8(COMMON_NAME)].concat(),
            ),
        )]
        .concat(),
    );
    let signature_algorithm = tlv(
        0x30,
        &[
            oid(&[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
            tlv(0x05, &[]),
        ]
        .concat(),
    );
    let extensions = tlv(
        0xa3,
        &tlv(
            0x30,
            &[
                extension(
                    &[0x55, 0x1d, 0x11],
                    false,
                    &tlv(0x30, &tlv(0x82, DNS_NAME.as_bytes())),
                ),
                extension(&[0x55, 0x1d, 0x0f], true, &tlv(0x03, &[0x02, 0x05, 0xa0])),
            ]
            .concat(),
        ),
    );
    let tbs = tlv(
        0x30,
        &[
            tlv(0xa0, &tlv(0x02, &[0x02])),
            tlv(0x02, &serial),
            signature_algorithm.clone(),
            name.clone(),
            tlv(
                0x30,
                &[
                    tlv(0x17, not_before.as_bytes()),
                    tlv(0x17, not_after.as_bytes()),
                ]
                .concat(),
            ),
            name,
            spki.to_vec(),
            extensions,
        ]
        .concat(),
    );
    let signing_key = SigningKey::<Sha256>::new(private.clone());
    let signature = signing_key.sign(&tbs);
    let mut signature_bits = vec![0u8];
    signature_bits.extend_from_slice(&signature.to_vec());
    Ok(tlv(
        0x30,
        &[tbs, signature_algorithm, tlv(0x03, &signature_bits)].concat(),
    ))
}

fn extension(oid_bytes: &[u8], critical: bool, value: &[u8]) -> Vec<u8> {
    let mut content = oid(oid_bytes);
    if critical {
        content.extend(tlv(0x01, &[0xff]));
    }
    content.extend(tlv(0x04, value));
    tlv(0x30, &content)
}

fn oid(bytes: &[u8]) -> Vec<u8> {
    tlv(0x06, bytes)
}

fn utf8(value: &str) -> Vec<u8> {
    tlv(0x0c, value.as_bytes())
}

fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(content.len() + 6);
    out.push(tag);
    let len = content.len();
    if len < 0x80 {
        out.push(len as u8);
    } else {
        let bytes = len.to_be_bytes();
        let first = bytes
            .iter()
            .position(|byte| *byte != 0)
            .unwrap_or(bytes.len() - 1);
        let significant = &bytes[first..];
        out.push(0x80 | significant.len() as u8);
        out.extend_from_slice(significant);
    }
    out.extend_from_slice(content);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_a_certificate_rustls_accepts() {
        let identity = LinkTlsIdentity::generate().expect("identity");
        assert_eq!(identity.fingerprint_sha256.len(), 64);
        identity.server_config().expect("server config");
    }

    #[test]
    fn persists_the_same_identity_and_private_key() {
        let dir = std::env::temp_dir().join(format!("mausvoice-link-tls-{}", uuid::Uuid::new_v4()));
        let first = LinkTlsIdentity::load_or_create(&dir).expect("create");
        let second = LinkTlsIdentity::load_or_create(&dir).expect("load");
        assert_eq!(first.fingerprint_sha256, second.fingerprint_sha256);
        assert_eq!(first.key_der, second.key_der);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(KEY_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0);
        }
        let _ = fs::remove_dir_all(dir);
    }
}
