// Amazon Location Service Integration
const AWS = require('aws-sdk');

// Initialize Location Service client with explicit credentials
// Support both AWS_ACCESS_KEY_ID and AWS_ACCESS_KEY for compatibility
const accessKeyId = process.env.AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

const locationService = new AWS.Location({
    region: process.env.AWS_REGION || 'us-east-1',
    // Credentials will be picked up from environment variables or AWS config
    // If not found, will throw CredentialsError
    accessKeyId: accessKeyId,
    secretAccessKey: secretAccessKey
});

// Resource names from environment variables
const MAP_NAME = process.env.LOCATION_MAP_NAME || 'FoodDelightMap';
const TRACKER_NAME = process.env.LOCATION_TRACKER_NAME || 'FoodDelightTracker';
const ROUTE_CALCULATOR_NAME = process.env.LOCATION_ROUTE_CALCULATOR_NAME || 'FoodDelightRouteCalculator';

/**
 * Get map resources (for frontend map rendering)
 * Returns temporary credentials for accessing map tiles
 */
async function getMapResources() {
    try {
        // Support both AWS_ACCESS_KEY_ID and AWS_ACCESS_KEY for compatibility
        const accessKeyId = process.env.AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY;
        const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

        // Log configuration for debugging
        console.log('Location Service Configuration:', {
            mapName: MAP_NAME,
            region: process.env.AWS_REGION || 'us-east-1',
            hasAccessKey: !!accessKeyId,
            hasSecretKey: !!secretAccessKey
        });

        // Check if AWS credentials are configured
        if (!accessKeyId || !secretAccessKey) {
            console.warn('AWS credentials not found in environment variables');
            return {
                success: false,
                error: 'AWS credentials not configured. Please add AWS_ACCESS_KEY_ID (or AWS_ACCESS_KEY) and AWS_SECRET_ACCESS_KEY to .env file',
                useFallback: true,
                errorCode: 'CredentialsError'
            };
        }

        // Get map resource details
        const mapParams = {
            MapName: MAP_NAME
        };

        console.log('Attempting to describe map:', mapParams);
        const mapData = await locationService.describeMap(mapParams).promise();
        
        console.log('Map resource found:', {
            mapName: MAP_NAME,
            mapArn: mapData.MapArn
        });

        // Get temporary credentials for map tiles
        // Note: In production, use AWS Cognito Identity Pool for secure access
        return {
            success: true,
            mapName: MAP_NAME,
            mapArn: mapData.MapArn,
            // For frontend, you'll need to use AWS Amplify or Cognito Identity Pool
            // to get temporary credentials
        };
    } catch (error) {
        // If Location Service not configured, return fallback
        if (error.code === 'ResourceNotFoundException') {
            console.warn(`Map '${MAP_NAME}' not found. Please create it in AWS Location Service.`);
            return {
                success: false,
                error: `Map '${MAP_NAME}' not found`,
                useFallback: true,
                errorCode: error.code
            };
        }
        if (error.code === 'AccessDeniedException') {
            console.warn('Access denied to Location Service. Check IAM permissions.');
            return {
                success: false,
                error: 'Access denied to Location Service',
                useFallback: true,
                errorCode: error.code
            };
        }
        if (error.code === 'CredentialsError') {
            console.warn('AWS credentials not configured. Check .env file.');
            return {
                success: false,
                error: 'AWS credentials not configured',
                useFallback: true,
                errorCode: error.code
            };
        }
        console.error('Error getting map resources:', error);
        console.error('Error details:', {
            code: error.code,
            message: error.message,
            statusCode: error.statusCode
        });
        return {
            success: false,
            error: error.message,
            errorCode: error.code,
            useFallback: true
        };
    }
}

/**
 * Create a device position (for tracking delivery driver)
 * @param {string} deviceId - Unique device/driver identifier
 * @param {number} longitude - Longitude coordinate
 * @param {number} latitude - Latitude coordinate
 * @param {Object} additionalData - Additional tracking data
 */
async function updateDevicePosition(deviceId, longitude, latitude, additionalData = {}) {
    try {
        await locationService.batchUpdateDevicePosition({
            TrackerName: TRACKER_NAME,
            Updates: [{
                DeviceId: deviceId,
                Position: [longitude, latitude],
                SampleTime: new Date().toISOString()
            }]
        }).promise();

        return {
            success: true,
            deviceId: deviceId,
            position: { longitude, latitude },
            timestamp: new Date().toISOString()
        };
    } catch (error) {
        // If Location Service not configured, return success anyway (for development)
        if (error.code === 'ResourceNotFoundException' || error.code === 'AccessDeniedException') {
            console.warn('Location Service tracker not configured, simulating position update');
            return {
                success: true,
                deviceId: deviceId,
                position: { longitude, latitude },
                timestamp: new Date().toISOString(),
                simulated: true
            };
        }
        console.error('Error updating device position:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Get current position of a device
 * @param {string} deviceId - Device/driver identifier
 */
async function getDevicePosition(deviceId) {
    try {
        const params = {
            TrackerName: TRACKER_NAME,
            DeviceId: deviceId
        };

        const result = await locationService.getDevicePosition(params).promise();
        
        return {
            success: true,
            deviceId: deviceId,
            position: {
                longitude: result.Position[0],
                latitude: result.Position[1]
            },
            receivedTime: result.ReceivedTime,
            sampleTime: result.SampleTime
        };
    } catch (error) {
        // If Location Service not configured, return null (will use lastDriverPosition from order)
        if (error.code === 'ResourceNotFoundException' || error.code === 'AccessDeniedException') {
            return {
                success: false,
                error: 'Location Service not configured',
                useFallback: true
            };
        }
        console.error('Error getting device position:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Calculate route between two points
 * @param {number} startLon - Start longitude
 * @param {number} startLat - Start latitude
 * @param {number} endLon - End longitude
 * @param {number} endLat - End latitude
 */
async function calculateRoute(startLon, startLat, endLon, endLat) {
    try {
        const params = {
            CalculatorName: ROUTE_CALCULATOR_NAME,
            DeparturePosition: [startLon, startLat],
            DestinationPosition: [endLon, endLat],
            TravelMode: 'Car', // Options: Car, Truck, Walking
            IncludeLegGeometry: true
        };

        const result = await locationService.calculateRoute(params).promise();
        
        return {
            success: true,
            distance: result.Summary.Distance, // in meters
            duration: result.Summary.DurationSeconds, // in seconds
            route: result.Legs[0].Geometry, // Route geometry for map display
            waypoints: result.Legs.map(leg => ({
                start: leg.StartPosition,
                end: leg.EndPosition,
                distance: leg.Distance,
                duration: leg.DurationSeconds
            }))
        };
    } catch (error) {
        // If Location Service not configured, return estimated route
        if (error.code === 'ResourceNotFoundException' || error.code === 'AccessDeniedException') {
            console.warn('Location Service not configured, using estimated route');
            // Calculate simple distance estimate (Haversine formula approximation)
            const R = 6371000; // Earth radius in meters
            const dLat = (endLat - startLat) * Math.PI / 180;
            const dLon = (endLon - startLon) * Math.PI / 180;
            const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                      Math.cos(startLat * Math.PI / 180) * Math.cos(endLat * Math.PI / 180) *
                      Math.sin(dLon/2) * Math.sin(dLon/2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
            const distance = R * c;
            const estimatedDuration = Math.ceil(distance / 10); // Assume 10 m/s average speed
            
            // Generate simple route geometry (straight line)
            const steps = 10;
            const route = [];
            for (let i = 0; i <= steps; i++) {
                const progress = i / steps;
                route.push([
                    startLon + (endLon - startLon) * progress,
                    startLat + (endLat - startLat) * progress
                ]);
            }
            
            return {
                success: true,
                distance: distance,
                duration: estimatedDuration,
                route: route,
                estimated: true
            };
        }
        console.error('Error calculating route:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Search for places (geocoding)
 * @param {string} text - Address or place name to search
 */
async function searchPlace(text) {
    try {
        const params = {
            IndexName: process.env.LOCATION_PLACE_INDEX_NAME || 'FoodDelightPlaceIndex',
            Text: text,
            MaxResults: 5
        };

        const result = await locationService.searchPlaceIndexForText(params).promise();
        
        return {
            success: true,
            results: result.Results.map(r => ({
                placeId: r.Place.PlaceId,
                text: r.Place.Label,
                geometry: {
                    longitude: r.Place.Geometry.Point[0],
                    latitude: r.Place.Geometry.Point[1]
                },
                address: r.Place.AddressNumber,
                street: r.Place.Street,
                municipality: r.Place.Municipality,
                region: r.Place.Region,
                country: r.Place.Country
            }))
        };
    } catch (error) {
        console.error('Error searching place:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Reverse geocoding - get address from coordinates
 * @param {number} longitude - Longitude
 * @param {number} latitude - Latitude
 */
async function reverseGeocode(longitude, latitude) {
    try {
        const params = {
            IndexName: process.env.LOCATION_PLACE_INDEX_NAME || 'FoodDelightPlaceIndex',
            Position: [longitude, latitude]
        };

        const result = await locationService.searchPlaceIndexForPosition(params).promise();
        
        if (result.Results && result.Results.length > 0) {
            const place = result.Results[0].Place;
            return {
                success: true,
                address: {
                    text: place.Label,
                    longitude: place.Geometry.Point[0],
                    latitude: place.Geometry.Point[1],
                    addressNumber: place.AddressNumber,
                    street: place.Street,
                    municipality: place.Municipality,
                    region: place.Region,
                    country: place.Country,
                    postalCode: place.PostalCode
                }
            };
        }
        
        return {
            success: false,
            error: 'No address found for coordinates'
        };
    } catch (error) {
        console.error('Error reverse geocoding:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

/**
 * Get tracking history for a device
 * @param {string} deviceId - Device identifier
 * @param {Date} startTime - Start time for tracking
 * @param {Date} endTime - End time for tracking
 */
async function getDevicePositionHistory(deviceId, startTime, endTime) {
    try {
        const params = {
            TrackerName: TRACKER_NAME,
            DeviceId: deviceId,
            StartTimeInclusive: startTime.toISOString(),
            EndTimeInclusive: endTime.toISOString()
        };

        const result = await locationService.getDevicePositionHistory(params).promise();
        
        return {
            success: true,
            positions: result.DevicePositions.map(pos => ({
                position: {
                    longitude: pos.Position[0],
                    latitude: pos.Position[1]
                },
                sampleTime: pos.SampleTime,
                receivedTime: pos.ReceivedTime,
                accuracy: pos.Accuracy
            }))
        };
    } catch (error) {
        console.error('Error getting device position history:', error);
        return {
            success: false,
            error: error.message
        };
    }
}

module.exports = {
    getMapResources,
    updateDevicePosition,
    getDevicePosition,
    calculateRoute,
    searchPlace,
    reverseGeocode,
    getDevicePositionHistory,
    MAP_NAME,
    TRACKER_NAME,
    ROUTE_CALCULATOR_NAME
};

