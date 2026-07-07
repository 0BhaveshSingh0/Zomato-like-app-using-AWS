// Amazon SES Service for sending notifications and OTP via Email
// Using AWS SES (Simple Email Service) for direct email delivery
const AWS = require('aws-sdk');

// Initialize SES client
// Support both AWS_ACCESS_KEY_ID and AWS_ACCESS_KEY for compatibility
const accessKeyId = process.env.AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

const ses = new AWS.SES({
    ...(accessKeyId && secretAccessKey ? {
        accessKeyId: accessKeyId,
        secretAccessKey: secretAccessKey
    } : {}),
    region: process.env.AWS_REGION || 'us-east-1'
});

// Sender email (must be verified in SES)
const FROM_EMAIL = process.env.SES_FROM_EMAIL || 'noreply@fooddelight.com';

/**
 * Send email notification via AWS SES
 * @param {string} email - Email address (recipient)
 * @param {string} subject - Email subject
 * @param {string} message - Email body/message (plain text)
 * @param {string} htmlMessage - Optional HTML message
 * @returns {Promise<Object>} Success status
 */
async function sendEmail(email, subject, message, htmlMessage = null) {
    try {
        if (!FROM_EMAIL) {
            console.error('SES_FROM_EMAIL not configured');
            return {
                success: false,
                error: 'SES_FROM_EMAIL not configured in .env file'
            };
        }

        console.log('Sending email:', { to: email, from: FROM_EMAIL, subject });

        // Check if recipient email is verified (for SES sandbox mode)
        // In sandbox mode, you can only send to verified emails
        console.log('Note: If you are in SES sandbox mode, the recipient email must be verified in AWS SES console.');

        const params = {
            Source: FROM_EMAIL,
            Destination: {
                ToAddresses: [email]
            },
            Message: {
                Subject: {
                    Data: subject,
                    Charset: 'UTF-8'
                },
                Body: {
                    Text: {
                        Data: message,
                        Charset: 'UTF-8'
                    }
                }
            }
        };

        // Add HTML body if provided
        if (htmlMessage) {
            params.Message.Body.Html = {
                Data: htmlMessage,
                Charset: 'UTF-8'
            };
        }

        const result = await ses.sendEmail(params).promise();
        
        console.log('Email sent successfully:', result.MessageId);
        return {
            success: true,
            messageId: result.MessageId
        };
    } catch (error) {
        // Handle common SES errors gracefully
        if (error.code === 'MessageRejected') {
            console.error('Email rejected - check sender/recipient verification:', error.message);
            console.error('If in SES sandbox mode, recipient email must be verified in AWS SES console.');
            return {
                success: false,
                error: 'Email rejected. If in SES sandbox mode, verify the recipient email in AWS SES console.',
                details: error.message
            };
        } else if (error.code === 'MailFromDomainNotVerifiedException') {
            console.error('Sender domain not verified:', error.message);
            return {
                success: false,
                error: 'Sender email domain not verified in SES.'
            };
        } else if (error.code === 'AccountSendingPausedException') {
            console.error('SES account sending paused:', error.message);
            return {
                success: false,
                error: 'SES account sending is paused. Check AWS SES console.'
            };
        } else if (error.code === 'ConfigurationSetDoesNotExistException') {
            console.error('Configuration set not found:', error.message);
            return {
                success: false,
                error: 'SES configuration set not found.'
            };
        }
        console.error('Error sending email:', error);
        console.error('Error code:', error.code);
        console.error('Error message:', error.message);
        return {
            success: false,
            error: error.message,
            code: error.code
        };
    }
}

/**
 * Send email notification (wrapper for backward compatibility)
 * @param {string} email - Email address
 * @param {string} subject - Email subject
 * @param {string} message - Email body
 * @returns {Promise<Object>} Success status
 */
async function sendEmailNotification(email, subject, message) {
    return await sendEmail(email, subject, message);
}


/**
 * Send OTP via Email
 * @param {string} email - Email address
 * @param {string} otp - OTP code
 * @returns {Promise<Object>} Success status
 */
async function sendOTP(email, otp) {
    const subject = 'FoodDelight - Order Verification Code';
    const message = `
Hello,

Your FoodDelight order verification code is: ${otp}

This code is valid for 10 minutes.

If you did not request this code, please ignore this email.

Thank you,
FoodDelight Team
    `.trim();
    
    const htmlMessage = `
    <html>
    <body style="font-family: Arial, sans-serif; padding: 20px;">
        <h2 style="color: #FF6B35;">FoodDelight - Order Verification Code</h2>
        <p>Hello,</p>
        <p>Your FoodDelight order verification code is:</p>
        <h1 style="color: #FF6B35; font-size: 32px; letter-spacing: 5px;">${otp}</h1>
        <p>This code is valid for 10 minutes.</p>
        <p>If you did not request this code, please ignore this email.</p>
        <p>Thank you,<br>FoodDelight Team</p>
    </body>
    </html>
    `;
    
    return await sendEmail(email, subject, message, htmlMessage);
}

/**
 * Send order status notification via Email
 * @param {string} email - Email address
 * @param {string} orderId - Order ID
 * @param {string} status - Order status
 * @param {string} customMessage - Custom message
 * @returns {Promise<Object>} Success status
 */
async function sendOrderNotification(email, orderId, status, customMessage = null) {
    const statusSubjects = {
        'pending': 'Order Placed - FoodDelight',
        'confirmed': 'Order Confirmed - FoodDelight',
        'preparing': 'Order Being Prepared - FoodDelight',
        'ready': 'Order Ready for Pickup - FoodDelight',
        'in_transit': 'Order On The Way - FoodDelight',
        'delivered': 'Order Delivered - FoodDelight'
    };

    const statusMessages = {
        'pending': `Your order ${orderId} has been placed and is being confirmed.`,
        'confirmed': `Your order ${orderId} has been confirmed and is being prepared.`,
        'preparing': `Your order ${orderId} is being prepared.`,
        'ready': `Your order ${orderId} is ready for pickup!`,
        'in_transit': `Your order ${orderId} is on the way! The driver is heading to your location.`,
        'delivered': `Your order ${orderId} has been delivered! Enjoy your meal!`
    };

    const subject = statusSubjects[status] || `Order Update - FoodDelight`;
    const message = customMessage || statusMessages[status] || `Update on your order ${orderId}: ${status}`;
    
    const emailBody = `
Hello,

${message}

Order ID: ${orderId}
Status: ${status}

Thank you for choosing FoodDelight!

Best regards,
FoodDelight Team
    `.trim();
    
    const htmlBody = `
    <html>
    <body style="font-family: Arial, sans-serif; padding: 20px;">
        <h2 style="color: #FF6B35;">${subject}</h2>
        <p>Hello,</p>
        <p>${message}</p>
        <p><strong>Order ID:</strong> ${orderId}<br>
        <strong>Status:</strong> ${status}</p>
        <p>Thank you for choosing FoodDelight!</p>
        <p>Best regards,<br>FoodDelight Team</p>
    </body>
    </html>
    `;
    
    return await sendEmail(email, subject, emailBody, htmlBody);
}

/**
 * Generate random OTP
 * @param {number} length - OTP length (default: 6)
 * @returns {string} OTP code
 */
function generateOTP(length = 6) {
    return Math.floor(100000 + Math.random() * 900000).toString().substring(0, length);
}

module.exports = {
    sendEmail,
    sendEmailNotification,
    sendOTP,
    sendOrderNotification,
    generateOTP
};

