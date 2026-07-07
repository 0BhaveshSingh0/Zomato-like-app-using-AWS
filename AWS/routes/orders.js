// Order management routes with location tracking and SNS notifications
const express = require('express');
const router = express.Router();
const { createOrder, getOrdersByUser, updateOrder, getOrderById } = require('../dynamodb-queries');
const { 
    updateDevicePosition, 
    getDevicePosition, 
    calculateRoute,
    getDevicePositionHistory 
} = require('../services/location-service');
const { sendOrderNotification, sendOTP, generateOTP } = require('../services/sns-service');

// Store OTPs temporarily (in production, use Redis or DynamoDB)
const otpStore = new Map(); // orderId -> { otp, phoneNumber, expiresAt }

// Track which orders are already being tracked to prevent duplicate tracking
const trackingOrders = new Set(); // orderId -> boolean

// Track which orders have already generated OTP to prevent duplicates
const otpGeneratedOrders = new Set(); // orderId -> boolean

// Create new order with delivery address
router.post('/create', async (req, res) => {
    try {
        const { userId, items, total, deliveryAddress, phoneNumber, restaurantId } = req.body;

        // Better validation with detailed error messages
        if (!userId) {
            return res.status(400).json({
                success: false,
                error: 'UserId is required'
            });
        }

        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'Items array is required and must not be empty'
            });
        }

        if (!total || typeof total !== 'number') {
            return res.status(400).json({
                success: false,
                error: 'Total is required and must be a number'
            });
        }

        if (!restaurantId) {
            return res.status(400).json({
                success: false,
                error: 'RestaurantId is required'
            });
        }

        // Get restaurant location (from restaurants data)
        let restaurants;
        try {
            const restaurantsData = require('../data/restaurants');
            restaurants = restaurantsData.restaurants || [];
        } catch (error) {
            console.error('Error loading restaurants data:', error);
            restaurants = [];
        }

        const restaurant = restaurants.find(r => r.id === parseInt(restaurantId));
        if (!restaurant) {
            return res.status(400).json({
                success: false,
                error: `Restaurant with ID ${restaurantId} not found`
            });
        }

        const restaurantLocation = {
            longitude: restaurant.longitude || -122.4194,
            latitude: restaurant.latitude || 37.7749
        };

        // Log received data for debugging
        console.log('Creating order with data:', {
            userId,
            itemsCount: items.length,
            total,
            restaurantId,
            hasDeliveryAddress: !!deliveryAddress
        });

        // Create order in DynamoDB
        const orderResult = await createOrder(userId, items, total, deliveryAddress, restaurantId);

        if (orderResult.success) {
            const order = orderResult.order;

            // Calculate route if delivery address provided
            if (deliveryAddress && deliveryAddress.longitude && deliveryAddress.latitude) {
                const routeResult = await calculateRoute(
                    restaurantLocation.longitude,
                    restaurantLocation.latitude,
                    deliveryAddress.longitude,
                    deliveryAddress.latitude
                );

                if (routeResult.success) {
                    order.estimatedDeliveryTime = routeResult.duration;
                    order.distance = routeResult.distance;
                    order.route = routeResult.route;
                    order.restaurantLocation = restaurantLocation;
                }
            }

        // Send initial notification (using email from userId)
        if (userId) {
            await sendOrderNotification(userId, order.orderId, 'pending');
        }

            // Start automatic order tracking
            startOrderTracking(order.orderId, phoneNumber, deliveryAddress, restaurantLocation).catch(err => {
                console.error('Error starting order tracking:', err);
            });

            res.json({
                success: true,
                order: order
            });
        } else {
            res.status(400).json(orderResult);
        }
    } catch (error) {
        console.error('Error creating order:', error);
        console.error('Request body:', req.body);
        res.status(500).json({
            success: false,
            error: 'Failed to create order',
            details: error.message
        });
    }
});

// Start automatic order tracking with timers
async function startOrderTracking(orderId, phoneNumber, deliveryAddress, restaurantLocation) {
    // Prevent duplicate tracking for the same order
    if (trackingOrders.has(orderId)) {
        console.warn(`Order ${orderId} is already being tracked. Skipping duplicate tracking.`);
        return;
    }
    
    trackingOrders.add(orderId);
    console.log(`Starting order tracking for ${orderId}`);

    // Get user email from order
    const order = await getOrderById(orderId);
    const userEmail = order ? order.userId : phoneNumber; // Use userId (email) as fallback

    // After 5 seconds: Order ready
    setTimeout(async () => {
        await updateOrder(orderId, { status: 'ready' });
        if (userEmail) {
            await sendOrderNotification(userEmail, orderId, 'ready');
        }
        console.log(`Order ${orderId} is ready`);
    }, 5000);

    // After 10 seconds: Driver arrives (in_transit)
    setTimeout(async () => {
        // Simulate driver position at restaurant
        const driverId = `DRIVER-${orderId}`;
        await updateDevicePosition(
            driverId,
            restaurantLocation.longitude,
            restaurantLocation.latitude
        );

        await updateOrder(orderId, { 
            status: 'in_transit',
            driverId: driverId
        });

        if (userEmail) {
            await sendOrderNotification(userEmail, orderId, 'in_transit');
        }
        console.log(`Order ${orderId} is in transit`);

        // Simulate driver moving towards delivery location
        if (deliveryAddress && deliveryAddress.longitude && deliveryAddress.latitude) {
            simulateDriverMovement(driverId, restaurantLocation, deliveryAddress, orderId, userEmail);
        }
    }, 10000);
}

// Simulate driver movement from restaurant to delivery location
function simulateDriverMovement(driverId, startLocation, endLocation, orderId, userEmail) {
    // Prevent multiple OTP generations for the same order
    if (otpGeneratedOrders.has(orderId)) {
        console.warn(`OTP already generated for order ${orderId}. Skipping driver movement simulation.`);
        return;
    }

    const steps = 20; // Number of position updates
    const stepDelay = 500; // 500ms between updates (10 seconds total)
    let currentStep = 0;
    let otpSent = false; // Flag to prevent multiple OTP sends
    let intervalId = null; // Store interval ID

    intervalId = setInterval(async () => {
        // Check if OTP already sent (safety check at start of callback)
        if (otpSent || otpGeneratedOrders.has(orderId)) {
            if (intervalId) {
                clearInterval(intervalId);
                intervalId = null;
            }
            return;
        }

        currentStep++;
        const progress = currentStep / steps;

        // Calculate intermediate position
        const longitude = startLocation.longitude + 
            (endLocation.longitude - startLocation.longitude) * progress;
        const latitude = startLocation.latitude + 
            (endLocation.latitude - startLocation.latitude) * progress;

        // Update driver position
        await updateDevicePosition(driverId, longitude, latitude);
        await updateOrder(orderId, {
            lastDriverPosition: {
                longitude: longitude,
                latitude: latitude,
                timestamp: new Date().toISOString()
            }
        });

        // When driver arrives, send OTP (only once)
        if (currentStep >= steps) {
            // Clear interval immediately to prevent further executions
            if (intervalId) {
                clearInterval(intervalId);
                intervalId = null;
            }

            // Double-check flag to prevent race conditions
            if (otpSent || otpGeneratedOrders.has(orderId)) {
                console.warn(`OTP already sent for order ${orderId}. Skipping.`);
                return;
            }
            
            otpSent = true; // Set flag immediately
            otpGeneratedOrders.add(orderId); // Mark order as having OTP generated
            
            // Generate and send OTP
            const otp = generateOTP();
            const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
            
            otpStore.set(orderId, {
                otp: otp,
                email: userEmail,
                expiresAt: expiresAt
            });

            console.log(`Driver arrived for order ${orderId}. Generating OTP...`);

            if (userEmail) {
                console.log(`Sending OTP to ${userEmail} for order ${orderId}`);
                try {
                    const otpResult = await sendOTP(userEmail, otp);
                    if (!otpResult.success) {
                        console.error('Failed to send OTP:', otpResult.error);
                    } else {
                        console.log('OTP sent successfully. MessageId:', otpResult.messageId);
                    }
                } catch (error) {
                    console.error('Error sending OTP:', error);
                }
                
                try {
                    await sendOrderNotification(userEmail, orderId, 'in_transit', 
                        `Your order ${orderId} has arrived! Please enter the OTP sent to your email to complete delivery.`);
                } catch (error) {
                    console.error('Error sending order notification:', error);
                }
            } else {
                console.warn(`No user email found for order ${orderId}`);
            }

            console.log(`OTP for order ${orderId}: ${otp}`);
        }
    }, stepDelay);
}

// Get order by ID
router.get('/:orderId', async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await getOrderById(orderId);

        if (order) {
            // Get current driver position if order is in transit
            if (order.status === 'in_transit' && order.driverId) {
                const positionResult = await getDevicePosition(order.driverId);
                if (positionResult.success) {
                    order.driverPosition = positionResult.position;
                } else if (order.lastDriverPosition) {
                    // Use last known position if real-time position not available
                    order.driverPosition = {
                        longitude: order.lastDriverPosition.longitude,
                        latitude: order.lastDriverPosition.latitude
                    };
                }
            }

            res.json({
                success: true,
                order: order
            });
        } else {
            res.status(404).json({
                success: false,
                error: 'Order not found'
            });
        }
    } catch (error) {
        console.error('Error getting order:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get order'
        });
    }
});

// Get user's orders
router.get('/user/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const orders = await getOrdersByUser(userId);

        res.json({
            success: true,
            orders: orders
        });
    } catch (error) {
        console.error('Error getting user orders:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get orders'
        });
    }
});

// Update order status
router.put('/:orderId/status', async (req, res) => {
    try {
        const { orderId } = req.params;
        const { status, driverId } = req.body;

        const result = await updateOrder(orderId, { status, driverId });

        if (result.success) {
            res.json(result);
        } else {
            res.status(400).json(result);
        }
    } catch (error) {
        console.error('Error updating order status:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update order status'
        });
    }
});

// Verify OTP and complete order
router.post('/:orderId/verify-otp', async (req, res) => {
    try {
        const { orderId } = req.params;
        const { otp } = req.body;

        const otpData = otpStore.get(orderId);

        if (!otpData) {
            return res.status(400).json({
                success: false,
                error: 'OTP not found or expired'
            });
        }

        if (new Date() > otpData.expiresAt) {
            otpStore.delete(orderId);
            otpGeneratedOrders.delete(orderId); // Remove from tracking set
            return res.status(400).json({
                success: false,
                error: 'OTP has expired'
            });
        }

        if (otpData.otp !== otp) {
            return res.status(400).json({
                success: false,
                error: 'Invalid OTP'
            });
        }

        // OTP verified - complete order
        const result = await updateOrder(orderId, { status: 'delivered' });
        
        if (result.success) {
            // Send delivery confirmation
            if (otpData.email) {
                await sendOrderNotification(otpData.email, orderId, 'delivered');
            }

            // Clean up OTP
            otpStore.delete(orderId);
            otpGeneratedOrders.delete(orderId); // Remove from tracking set

            res.json({
                success: true,
                message: 'Order delivered successfully!',
                order: result.order
            });
        } else {
            res.status(400).json(result);
        }
    } catch (error) {
        console.error('Error verifying OTP:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to verify OTP'
        });
    }
});

// Resend OTP
router.post('/:orderId/resend-otp', async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await getOrderById(orderId);

        if (!order || order.status !== 'in_transit') {
            return res.status(400).json({
                success: false,
                error: 'Order not found or not ready for delivery'
            });
        }

        // Use user email from order
        const userEmail = order.userId; // userId is the email

        // Generate new OTP
        const otp = generateOTP();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

        otpStore.set(orderId, {
            otp: otp,
            email: userEmail,
            expiresAt: expiresAt
        });

        // Send OTP
        console.log(`Resending OTP to ${userEmail} for order ${orderId}`);
        const sendResult = await sendOTP(userEmail, otp);
        
        if (!sendResult.success) {
            console.error('Failed to resend OTP:', sendResult.error);
        } else {
            console.log('OTP resent successfully');
        }

        if (sendResult.success) {
            res.json({
                success: true,
                message: 'OTP resent successfully'
            });
        } else {
            res.status(400).json(sendResult);
        }
    } catch (error) {
        console.error('Error resending OTP:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to resend OTP'
        });
    }
});

// Update driver position (for tracking)
router.post('/:orderId/track', async (req, res) => {
    try {
        const { orderId } = req.params;
        const { longitude, latitude, driverId } = req.body;

        if (!driverId) {
            return res.status(400).json({
                success: false,
                error: 'Driver ID is required'
            });
        }

        // Update device position in Location Service
        const positionResult = await updateDevicePosition(
            driverId,
            longitude,
            latitude
        );

        if (positionResult.success) {
            // Update order with latest position
            await updateOrder(orderId, {
                lastDriverPosition: {
                    longitude: longitude,
                    latitude: latitude,
                    timestamp: new Date().toISOString()
                }
            });

            res.json({
                success: true,
                position: positionResult.position,
                timestamp: positionResult.timestamp
            });
        } else {
            res.status(400).json(positionResult);
        }
    } catch (error) {
        console.error('Error tracking order:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update tracking'
        });
    }
});

// Get order tracking history
router.get('/:orderId/tracking-history', async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await getOrderById(orderId);

        if (!order || !order.driverId) {
            return res.status(404).json({
                success: false,
                error: 'Order or driver not found'
            });
        }

        // Get order creation time and current time
        const startTime = new Date(order.createdAt);
        const endTime = new Date();

        const historyResult = await getDevicePositionHistory(
            order.driverId,
            startTime,
            endTime
        );

        if (historyResult.success) {
            res.json({
                success: true,
                positions: historyResult.positions
            });
        } else {
            res.status(400).json(historyResult);
        }
    } catch (error) {
        console.error('Error getting tracking history:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get tracking history'
        });
    }
});

module.exports = router;
