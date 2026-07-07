// Authentication API routes for DynamoDB
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { 
    registerUser, 
    getUserByEmail, 
    updateUserSession 
} = require('../dynamodb-queries');

// Register new user
router.post('/register', async (req, res) => {
    try {
        const { name, email, password } = req.body;

        // Validate input
        if (!name || !email || !password) {
            return res.status(400).json({ 
                success: false, 
                error: 'Name, email, and password are required' 
            });
        }

        if (password.length < 6) {
            return res.status(400).json({ 
                success: false, 
                error: 'Password must be at least 6 characters' 
            });
        }

        // Hash password
        const hashedPassword = await bcrypt.hash(password, 10);

        // Register user in DynamoDB
        const result = await registerUser(name, email, hashedPassword);

        if (result.success) {
            // Generate session ID
            const sessionId = require('crypto').randomBytes(32).toString('hex');
            await updateUserSession(email, sessionId);

            res.json({
                success: true,
                user: result.user,
                sessionId: sessionId
            });
        } else {
            res.status(400).json(result);
        }
    } catch (error) {
        console.error('Registration error:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Internal server error' 
        });
    }
});

// Login user
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        // Validate input
        if (!email || !password) {
            return res.status(400).json({ 
                success: false, 
                error: 'Email and password are required' 
            });
        }

        // Get user from DynamoDB
        const user = await getUserByEmail(email);

        if (!user) {
            return res.status(401).json({ 
                success: false, 
                error: 'User not found' 
            });
        }

        // Verify password
        const isValid = await bcrypt.compare(password, user.password);

        if (isValid) {
            // Generate session ID
            const sessionId = require('crypto').randomBytes(32).toString('hex');
            await updateUserSession(email, sessionId);

            res.json({
                success: true,
                user: {
                    userId: user.userId,
                    name: user.name,
                    email: user.email
                },
                sessionId: sessionId
            });
        } else {
            res.status(401).json({ 
                success: false, 
                error: 'Invalid password' 
            });
        }
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Internal server error' 
        });
    }
});

// Verify session (optional)
router.get('/verify-session', async (req, res) => {
    try {
        const sessionId = req.headers['x-session-id'];
        
        if (!sessionId) {
            return res.status(401).json({ 
                success: false, 
                error: 'No session provided' 
            });
        }

        const { getUserBySession } = require('../dynamodb-queries');
        const user = await getUserBySession(sessionId);

        if (user) {
            res.json({
                success: true,
                user: {
                    userId: user.userId,
                    name: user.name,
                    email: user.email
                }
            });
        } else {
            res.status(401).json({ 
                success: false, 
                error: 'Invalid session' 
            });
        }
    } catch (error) {
        console.error('Session verification error:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Internal server error' 
        });
    }
});

module.exports = router;

