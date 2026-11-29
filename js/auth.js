/*
 * Password check for the support rep view. Only a salted PBKDF2 hash is kept, never the password.
 * Ported from AuthService.java; hashes are interchangeable with the Java version.
 *
 * IMPORTANT: on a static website this only hides the rep screen. Anyone can read the page's code and
 * skip it. Once the app has a server or shared database, enforce roles on the server.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    const ALGORITHM = "pbkdf2-sha256";
    const ITERATIONS = 600000;

    const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

    function fromHex(hex) {
        if (!/^([0-9a-fA-F]{2})+$/.test(hex)) throw new Error("bad hex");
        const out = new Uint8Array(hex.length / 2);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
        return out;
    }

    async function derive(password, salt, iterations, bits) {
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password),
            "PBKDF2", false, ["deriveBits"]);
        const buf = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, bits);
        return new Uint8Array(buf);
    }

    class AuthService {
        constructor(storedHash) {
            this.stored = storedHash;
        }

        /** Uses REP_PASSWORD_HASH from config.js. There is no built-in password: if it is empty, nobody can log in. */
        static fromConfig(config) {
            const h = config && typeof config.REP_PASSWORD_HASH === "string" ? config.REP_PASSWORD_HASH.trim() : "";
            return new AuthService(h);
        }

        /** True when a well-formed hash is set, so a login attempt can succeed at all. */
        isConfigured() {
            const parts = String(this.stored || "").split("$");
            return parts.length === 4 && parts[0] === ALGORITHM;
        }

        async verify(password) {
            try {
                const parts = String(this.stored).split("$");
                if (parts.length !== 4 || parts[0] !== ALGORITHM) return false;
                const iterations = parseInt(parts[1], 10);
                if (!(iterations > 0)) return false;
                const salt = fromHex(parts[2]);
                const expected = fromHex(parts[3]);
                const actual = await derive(String(password), salt, iterations, expected.length * 8);
                let diff = 0;   // constant-time comparison
                for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ actual[i];
                return diff === 0;
            } catch (e) {
                return false;
            }
        }

        static async hash(password) {
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const hash = await derive(String(password), salt, ITERATIONS, 256);
            return ALGORITHM + "$" + ITERATIONS + "$" + toHex(salt) + "$" + toHex(hash);
        }
    }

    DA.AuthService = AuthService;
})();
