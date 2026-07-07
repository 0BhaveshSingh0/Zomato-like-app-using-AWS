// Location Service API routes
const express = require('express');
const router = express.Router();
const { getMapResources, searchPlace, reverseGeocode, MAP_NAME } = require('../services/location-service');
const AWS = require('aws-sdk');

// Initialize Location Service client
// Support both AWS_ACCESS_KEY_ID and AWS_ACCESS_KEY for compatibility
const accessKeyId = process.env.AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

const locationService = new AWS.Location({
    region: process.env.AWS_REGION || 'us-east-1',
    ...(accessKeyId && secretAccessKey ? {
        accessKeyId: accessKeyId,
        secretAccessKey: secretAccessKey
    } : {})
});

// Get map resources for frontend
router.get('/map-resources', async (req, res) => {
    try {
        console.log('Map resources endpoint called');
        const result = await getMapResources();
        console.log('Map resources result:', JSON.stringify(result, null, 2));
        res.json(result);
    } catch (error) {
        console.error('Error getting map resources:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get map resources',
            details: error.message
        });
    }
});

// Serve map tiles (proxy endpoint) - This allows frontend to use Location Service maps
// without needing Cognito Identity Pool setup
router.get('/map-tile/:z/:x/:y', async (req, res) => {
    try {
        // req.params are always strings in Express, but ensure they're strings
        const z = String(req.params.z);
        const x = String(req.params.x);
        const y = String(req.params.y);
        const mapName = MAP_NAME;
        const zoomLevel = parseInt(z, 10);
        
        // Validate zoom level (RasterEsriImagery supports up to zoom 20)
        // But we'll allow up to 20 for raster tiles
        if (zoomLevel > 20) {
            // Return 204 No Content for zoom levels beyond max
            return res.status(204).send();
        }
        
        if (!mapName) {
            console.warn('Map tile requested but MAP_NAME not configured');
            return res.status(204).send(); // No Content - map will handle missing tiles
        }
        
        // AWS Location Service requires Z, X, Y as strings
        const params = {
            MapName: mapName,
            Z: z, // Already a string from req.params
            X: x, // Already a string from req.params
            Y: y  // Already a string from req.params
        };
        
        console.log('Requesting map tile:', params);
        
        try {
            const result = await locationService.getMapTile(params).promise();
            
            // Validate that we got valid tile data
            if (!result.Blob) {
                console.warn(`No blob data for tile ${z}/${x}/${y}`);
                return res.status(204).send(); // No Content
            }
            
            // AWS Location Service returns Blob as Uint8Array or Buffer
            // Convert to Buffer if needed
            let blobBuffer;
            if (Buffer.isBuffer(result.Blob)) {
                blobBuffer = result.Blob;
            } else if (result.Blob instanceof Uint8Array) {
                blobBuffer = Buffer.from(result.Blob);
            } else if (typeof result.Blob === 'string') {
                // If it's a base64 string, decode it
                blobBuffer = Buffer.from(result.Blob, 'base64');
            } else {
                // Try to convert it
                blobBuffer = Buffer.from(result.Blob);
            }
            
            if (!blobBuffer || blobBuffer.length === 0) {
                console.warn(`Empty tile data for ${z}/${x}/${y}`);
                return res.status(204).send(); // No Content
            }
            
            const contentType = result.ContentType || 'image/png';
            
            // AWS Location Service RasterEsriImagery returns raster tiles (PNG/JPEG images)
            // These are image files that MapLibre can render directly
            // Check if it's a valid image format
            // PNG: starts with 89 50 4E 47
            // JPEG: starts with FF D8 FF
            // WebP: starts with 52 49 46 46 (RIFF)
            
            const isPNG = blobBuffer.length >= 4 && 
                blobBuffer[0] === 0x89 && blobBuffer[1] === 0x50 && blobBuffer[2] === 0x4E && blobBuffer[3] === 0x47;
            const isJPEG = blobBuffer.length >= 3 && 
                blobBuffer[0] === 0xFF && blobBuffer[1] === 0xD8 && blobBuffer[2] === 0xFF;
            const isWebP = blobBuffer.length >= 4 && 
                blobBuffer[0] === 0x52 && blobBuffer[1] === 0x49 && blobBuffer[2] === 0x46 && blobBuffer[3] === 0x46;
            
            const isValidImage = isPNG || isJPEG || isWebP;
            
            // For RasterEsriImagery, we expect image tiles
            // If we get vector tiles (Protobuf), the map style hasn't been updated yet
            if (!isValidImage) {
                // Might be a vector tile or invalid data
                if (blobBuffer.length < 100) {
                    // Too small to be a valid tile
                    const preview = blobBuffer.slice(0, Math.min(50, blobBuffer.length)).toString('hex');
                    console.warn(`Invalid tile data for ${z}/${x}/${y}, length: ${blobBuffer.length}, preview: ${preview}`);
                    return res.status(204).send(); // No Content - map will handle missing tiles
                } else {
                    // Large but not an image - this is likely a vector tile (Protobuf)
                    // The map style is still VectorEsriStreets, not RasterEsriImagery
                    console.warn(`Tile ${z}/${x}/${y} is not a valid image format (PNG/JPEG/WebP). Length: ${blobBuffer.length}`);
                    console.warn(`This indicates the map is still using VectorEsriStreets style. Please update to RasterEsriImagery in AWS.`);
                    // Return 204 to prevent image decoding errors in the browser
                    return res.status(204).send(); // No Content - map will handle missing tiles
                }
            }
            
            // Set appropriate content type for raster image tiles
            if (isPNG) {
                res.setHeader('Content-Type', 'image/png');
            } else if (isJPEG) {
                res.setHeader('Content-Type', 'image/jpeg');
            } else if (isWebP) {
                res.setHeader('Content-Type', 'image/webp');
            } else {
                // Use the content type from AWS response
                res.setHeader('Content-Type', contentType);
            }
            
            // Set appropriate headers (Content-Type already set above)
            res.setHeader('Cache-Control', 'public, max-age=86400'); // Cache for 24 hours
            res.setHeader('Access-Control-Allow-Origin', '*'); // Allow CORS
            
            // Send tile data
            res.send(blobBuffer);
        } catch (tileError) {
            // If tile request fails, return 204 instead of error
            console.warn(`Error getting tile ${z}/${x}/${y}:`, tileError.message);
            return res.status(204).send(); // No Content - map will handle missing tiles gracefully
        }
    } catch (error) {
        // If Location Service not configured, return 204 (No Content) so map handles it gracefully
        if (error.code === 'ResourceNotFoundException') {
            console.warn(`Map tile requested but map '${MAP_NAME}' not found`);
            return res.status(204).send(); // No Content - map will handle missing tiles
        }
        if (error.code === 'AccessDeniedException') {
            console.warn('Access denied when getting map tile');
            return res.status(204).send(); // No Content
        }
        if (error.code === 'CredentialsError') {
            console.warn('AWS credentials error when getting map tile');
            return res.status(204).send(); // No Content
        }
        if (error.code === 'ValidationException') {
            // Handle zoom level validation errors
            if (error.message && error.message.includes('maximum zoom')) {
                // This error indicates the map is still using VectorEsriStreets (max zoom 15)
                // instead of RasterEsriImagery (supports higher zoom)
                if (error.message.includes('VectorEsriStreets')) {
                    console.warn(`Map style is still VectorEsriStreets. Please update to RasterEsriImagery in AWS Location Service.`);
                }
                return res.status(204).send(); // No Content for invalid zoom
            }
            console.warn('Validation error getting map tile:', error.message);
            return res.status(204).send(); // No Content
        }
        console.error('Error getting map tile:', error.message);
        // Return 204 instead of error to prevent map decoding errors
        return res.status(204).send();
    }
});

// Search for places (geocoding)
router.get('/search', async (req, res) => {
    try {
        const { text } = req.query;
        
        if (!text) {
            return res.status(400).json({
                success: false,
                error: 'Search text is required'
            });
        }

        const result = await searchPlace(text);
        res.json(result);
    } catch (error) {
        console.error('Error searching place:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to search place'
        });
    }
});

// Reverse geocode - get address from coordinates
router.get('/reverse-geocode', async (req, res) => {
    try {
        const { longitude, latitude } = req.query;
        
        if (!longitude || !latitude) {
            return res.status(400).json({
                success: false,
                error: 'Longitude and latitude are required'
            });
        }

        const result = await reverseGeocode(
            parseFloat(longitude),
            parseFloat(latitude)
        );
        res.json(result);
    } catch (error) {
        console.error('Error reverse geocoding:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to reverse geocode'
        });
    }
});

module.exports = router;

