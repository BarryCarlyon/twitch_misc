import "dotenv/config";

import * as path from 'node:path';

// Require depedancies
// express is used for handling incoming HTTP requests "like a webserver"
import express from "express";

// cypto handles Crpytographic functions, sorta like passwords (for a bad example)
import { createHash, randomBytes } from 'node:crypto';

// OIDC FUN STUFF
import jsonwebtoken from "jsonwebtoken";

let oidc_data = {};
let verifier_options;
let verifier_client;

import jwksClient from 'jwks-rsa';

// Fetch OpenID data

// Twitch provides a endpoint that contains information about openID
// This includes the relevant endpoitns for authentatication
// And the available scopes
// And the keys for validation JWT's
async function getOpenIDConfig() {
    let resp = await fetch(
        'https://id.twitch.tv/oauth2/.well-known/openid-configuration',
        {
            method: 'GET',
            headers: {
                'Accept': 'application/json'
            }
        }
    );
    oidc_data = await resp.json();
    console.log('BOOT: Got openID config');

    verifier_options = {
        algorithms: oidc_data.id_token_signing_alg_values_supported,
        audience: process.env.CLIENT_ID,
        issuer: oidc_data.issuer
    }

    verifier_client = jwksClient({
        jwksUri: oidc_data.jwks_uri
    });
}
getOpenIDConfig();

    // https://github.com/auth0/node-jsonwebtoken
    function getKey(header, callback) {
        verifier_client.getSigningKey(header.kid, function(err, key) {
            var signingKey = key.publicKey || key.rsaPublicKey;
            callback(null, signingKey);
        });
    }

// Express basics
const app = express();
import { Server } from "http";

const http = Server(app);
http.listen(process.env.SERVER_PORT, function () {
    console.log(new Date(), `booted express on ${process.env.SERVER_PORT}`);
});

// For production see the node in the README.md
// ## Nginx and Cookie Security
// https://expressjs.com/en/advanced/best-practice-security.html#use-cookies-securely

// Setup a session manager
import session from 'express-session';
app.use(session({
    secret: randomBytes(4).toString('base64'),
    resave: true,
    saveUninitialized: false,
    cookie: {
        secure: false,
        maxAge: (15 * 60 * 1000)
    },
    rolling: true
}));

// Using Pug to make rendering easier
app.set('views', path.join(import.meta.dirname, 'views'));
app.set('view engine', 'pug');
app.locals.basedir = path.join(import.meta.dirname, 'views');

app.set('view options', {
   debug: false,
   compileDebug: false
});

// need a script
app.use(express.static(path.join(import.meta.dirname, 'public')));

/* Flash Warnings/Error handler */
app.use(function(req,res,next) {
    var flash = {
        error:      (req.session.error ? req.session.error : false),
        warning:    (req.session.warning ? req.session.warning : false),
        success:    (req.session.success ? req.session.success : false)
    }
    res.locals.flash = flash;

    if (req.session.error) { req.session.error = ''; }
    if (req.session.warning) { req.session.warning = ''; }
    if (req.session.success) { req.session.success = ''; }

    next();
});

// Routes
app
    .route('/')
    .get(async (req, res) => {
        console.log('Incoming get request');

        if (req.session.token) {
            // probably logged in
            // and will suffice for this example

            // validate and return the token details
            let resp = await fetch(
                'https://id.twitch.tv/oauth2/validate',
                {
                    headers: {
                        Authorization: `Bearer ${req.session.token.access_token}`
                    }
                }
            )
            if (resp.status != 200) {
                req.session.error = 'Token not valid!';
                res.redirect('/');
                return;
            }

            console.log(req.session.user);
            console.log(req.session.payload);

            res.render(
                'loggedin',
                {
                    user: req.session.user,
                    payload: req.session.payload,
                    token: await resp.json()
                }
            );

            return
        }

        // test for query string parameters
        console.log(req.query);
        let { code, error, error_description, scope, state } = req.query;

        if (code) {
            // do the oAuth dance and exchange the token for a user token

            // first validate the state is valid
            state = decodeURIComponent(state);

            if (req.session.state != state) {
                req.session.error = 'State does not match. Please try again!';
                res.redirect('/');
                return;
            }

            let code_verifier = req.session.codeVerifier;
            let nonce = req.session.nonce;

            // done with the state params
            delete req.session.state;
            delete req.session.codeVerifier;
            delete req.session.nonce;

            // start the oAuth dance
            let resp = await fetch(
                oidc_data.token_endpoint,
                {
                    "method": 'POST',
                    "headers": {
                        "Accept": "application/json"
                    },
                    "body": new URLSearchParams({
                        client_id: process.env.CLIENT_ID,
                        client_secret: process.env.CLIENT_SECRET,
                        code,
                        grant_type: 'authorization_code',
                        redirect_uri: process.env.REDIRECT_URI,
                        code_verifier
                    })
                }
            );
            if (resp.status != 200) {
                // the oAuth dance failed
                req.session.error = 'An Error occured: ' + await resp.text();
                res.redirect('/');

                return;
            }

            // oAuth dance success!
            req.session.token = await resp.json();
            // console.log(resp.body);

            /*
            console.log('check', {
                ...verifier_options,
                nonce
            });
            */

            jsonwebtoken.verify(req.session.token.id_token, getKey, {
                ...verifier_options,
                nonce
            }, async function(err, payload) {
                if (err) {
                    if (err.Error) {
                        req.session.warning = 'Error: ' + err.Error;
                    } else if (err.body && err.body.message) {
                        req.session.warning = 'Error: ' + err.body.message;
                    } else {
                        console.log(err);
                    }

                    req.session.error = 'Twitch Hiccuped';
                    res.redirect('/');
                } else {
                    console.log('Login From', payload.sub, payload);

                    req.session.payload = payload;

                    let userInfo = await fetch(
                        oidc_data.userinfo_endpoint,
                        {
                            method: 'GET',
                            headers: {
                                'Accept': 'application/json',
                                'Authorization': `Bearer ${req.session.token.access_token}`
                            }
                        }
                    );
                    if (userInfo.status != 200) {
                        req.session.error = 'Twitch Hiccuped b';
                        req.session.warning = 'Error: ' + await userInfo.text();

                        res.redirect('/');
                        return;
                    }
                    req.session.user = await userInfo.json();

                    res.redirect('/');
                }
            });

            return;
        }

        var auth_error = '';
        if ( error ) {
            auth_error = 'oAuth Error ' + error_description;
        }

        // this just passes a bunch of vairables to the view
        // and the view handles the display logic
        // it's a non exhaustive list of scopes tha exist
        res.render('login', {
            auth_error,
            state: req.session.state
        });
    })
    .post((req, res) => {
        console.log('Incoming post request');
        res.redirect('/');
    });

app
    .route('/login/')
    .get((req, res) => {
        console.log('Incoming login request');

        // We use state to defend against CSRF attacks.
        // We'll generate one and store it in the session
        // twitch will return it to us later
        req.session.state = randomBytes(16).toString('base64');

        const codeVerifier = randomBytes(32).toString('base64');
        let hashWith = '';
        // it should always be S256
        // but PLAIN is valid per RFC but S256 is PREFERRED
        if (oidc_data.code_challenge_methods_supported[0] == 'S256') {
            hashWith = 'sha256';
        } else {
            res.send("Cannot handle", oidc_data.code_challenge_methods_supported[0]);
            return;
        }
        console.log('off we go', hashWith);
        const code_challenge = createHash(hashWith)
            .update(codeVerifier)
            .digest('base64url');
        const nonce = randomBytes(16).toString('base64url');

        req.session.codeVerifier = codeVerifier;
        req.session.nonce = nonce;

        // construct the linking URL
        const loginUrl = new URL(oidc_data.authorization_endpoint);
        loginUrl.search = new URLSearchParams({
            client_id: process.env.CLIENT_ID,
            redirect_uri: process.env.REDIRECT_URI,
            response_type: 'code',
            force_verify: 'true',
            scope: oidc_data.scopes_supported.join(' ') + ' user:read:email',
            claims: JSON.stringify({
                userinfo: {
                    email:null,
                    email_verified:null,
                    picture:null,
                    preferred_username:null
                }
            }),
            state: req.session.state,
            code_challenge,
            code_challenge_method: oidc_data.code_challenge_methods_supported[0],
            nonce
        });

        console.log('Redirect to', loginUrl.toString());
        res.redirect(loginUrl.toString());
    });

app
    .route('/logout/')
    .get((req, res) => {
        console.log('Incoming logout request');

        // and dump
        req.session.destroy();
        res.redirect('/');
    });
