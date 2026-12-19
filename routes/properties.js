const express = require('express');
const router = express.Router();
const db = require('../config/db');
const upload = require('../config/multerConfig');
const protect = require('../middleware/authMiddleware');

// Helper: treat true / 'true' / 1 / '1' as true
// (the add form sends text, the edit form sends real booleans)
const isTrue = (v) => v === true || v === 'true' || v === 1 || v === '1';

// Helper: check the three area units against the area_units table.
// If a unit is missing or unknown, use the fallback
// (sq ft for new listings, the already-saved unit for edits).
function resolveUnits(requested, fallbacks, callback) {
    db.query('SELECT code FROM area_units', (err, rows) => {
        if (err) return callback(err);
        const valid = rows.map(r => r.code);
        const pick = (unit, fallback) => (unit && valid.includes(unit) ? unit : fallback);
        callback(null, {
            plot: pick(requested.plot_size_unit, fallbacks.plot),
            built: pick(requested.built_up_area_unit, fallbacks.built),
            carpet: pick(requested.carpet_area_unit, fallbacks.carpet)
        });
    });
}

// ADD PROPERTY (protected, with image upload)
router.post('/add', protect, (req, res, next) => {
    upload.array('images', 5)(req, res, (err) => {
        if (err) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ message: 'Each image must be under 5MB' });
            }
            return res.status(400).json({ message: 'Error uploading images', error: err.message });
        }
        next();
    });
}, (req, res) => {
    const {
        title, description, price, location, property_type, purpose,
        negotiable_price, address, plot_size, built_up_area, carpet_area,
        floor_number, total_floors, bedrooms, bathrooms, balconies,
        parking, furnished_status, property_age, facing, ownership_type,
        availability_date, nearby_landmarks, latitude, longitude, is_official,
        plot_size_unit, built_up_area_unit, carpet_area_unit
    } = req.body;
    const userId = req.userId;

    if (!title || !price || !location || !purpose || !furnished_status || !property_age) {
        return res.status(400).json({
            message: 'Please fill all required fields',
            missing: { title: !title, price: !price, location: !location, purpose: !purpose, furnished_status: !furnished_status, property_age: !property_age }
        });
    }
    const isCommercialOrPlot = property_type === 'Commercial' || property_type === 'Plot';
    if (!isCommercialOrPlot && (!bedrooms || !bathrooms)) {
        return res.status(400).json({ message: 'Please fill in Bedrooms and Bathrooms' });
    }

    resolveUnits(
        { plot_size_unit, built_up_area_unit, carpet_area_unit },
        { plot: 'sqft', built: 'sqft', carpet: 'sqft' },
        (unitErr, units) => {
            if (unitErr) return res.status(500).json({ message: 'Error checking area units', error: unitErr });

            const sql = `INSERT INTO properties 
                (user_id, title, description, price, location, property_type, purpose,
                negotiable_price, address, plot_size, built_up_area, carpet_area,
                floor_number, total_floors, bedrooms, bathrooms, balconies,
                parking, furnished_status, property_age, facing, ownership_type,
                availability_date, nearby_landmarks, latitude, longitude, is_official,
                plot_size_unit, built_up_area_unit, carpet_area_unit) 
                VALUES (${Array(30).fill('?').join(', ')})`;

            db.query(sql, [
                userId, title, description, price, location, property_type, purpose,
                isTrue(negotiable_price) ? 1 : 0, address || null, plot_size || null, built_up_area || null, carpet_area || null,
                floor_number || null, total_floors || null, bedrooms || null, bathrooms || null, balconies || null,
                isTrue(parking) ? 1 : 0, furnished_status, property_age, facing || null, ownership_type || null,
                availability_date || null, nearby_landmarks || null, latitude || null, longitude || null, isTrue(is_official) ? 1 : 0,
                units.plot, units.built, units.carpet
            ],
            (err, result) => {
                if (err) return res.status(500).json({ message: 'Error adding property', error: err });

                const propertyId = result.insertId;

                if (req.files && req.files.length > 0) {
                    const imageValues = req.files.map(file => [propertyId, file.path]);
                    const imgSql = 'INSERT INTO property_images (property_id, image_path) VALUES ?';
                    db.query(imgSql, [imageValues], (imgErr) => {
                        if (imgErr) console.error(imgErr);
                    });
                }

                res.status(201).json({ message: 'Property added successfully!', propertyId });
            });
        }
    );
});

// GET ALL PROPERTIES (with optional filters)
router.get('/', (req, res) => {
    const { location, purpose, property_type, minPrice, maxPrice, bedrooms, bathrooms, furnished_status } = req.query;

    let sql = `
        SELECT p.*, 
        (SELECT image_path FROM property_images WHERE property_id = p.id LIMIT 1) AS thumbnail
        FROM properties p WHERE 1=1
    `;
    const params = [];

    if (location) {
        const words = location.trim().split(/\s+/);
        words.forEach(word => {
            sql += ' AND (p.location LIKE ? OR p.address LIKE ? OR p.nearby_landmarks LIKE ? OR p.title LIKE ?)';
            params.push(`%${word}%`, `%${word}%`, `%${word}%`, `%${word}%`);
        });
    }
    if (purpose) {
        sql += ' AND purpose = ?';
        params.push(purpose);
    }
    if (property_type) {
        sql += ' AND property_type = ?';
        params.push(property_type);
    }
    if (minPrice) {
        sql += ' AND price >= ?';
        params.push(minPrice);
    }
    if (maxPrice) {
        sql += ' AND price <= ?';
        params.push(maxPrice);
    }
    if (bedrooms) {
        sql += ' AND bedrooms >= ?';
        params.push(bedrooms);
    }
    if (bathrooms) {
        sql += ' AND bathrooms >= ?';
        params.push(bathrooms);
    }
    if (furnished_status) {
        sql += ' AND furnished_status = ?';
        params.push(furnished_status);
    }
    sql += ' ORDER BY p.is_official DESC, p.created_at DESC';
    db.query(sql, params, (err, results) => {
        if (err) return res.status(500).json({ message: 'Error fetching properties', error: err });
        res.json(results);
    });
});

// GET ALL AREA UNITS (used by the unit dropdowns)
// This must stay ABOVE the '/:id' route, or "units" would be read as a property id.
router.get('/units', (req, res) => {
    const sql = 'SELECT code, label, sq_metres, display_order, is_common FROM area_units ORDER BY display_order';
    db.query(sql, (err, results) => {
        if (err) return res.status(500).json({ message: 'Error fetching units', error: err });
        res.json(results.map(u => ({ ...u, sq_metres: Number(u.sq_metres) })));
    });
});

// GET PROPERTY IMAGES WITH IDs
router.get('/images/:propertyId', (req, res) => {
    const propertyId = req.params.propertyId;
    const sql = 'SELECT id, image_path FROM property_images WHERE property_id = ?';
    db.query(sql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Error fetching images', error: err });
        res.json(results);
    });
});

// GET SINGLE PROPERTY (with its images)
router.get('/:id', (req, res) => {
    const propertyId = req.params.id;

    const sql = `SELECT p.*, u.phone as owner_phone, u.name as owner_name, u.email as owner_email FROM properties p JOIN users u ON p.user_id = u.id WHERE p.id = ?`;
    db.query(sql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Error fetching property', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });

        const property = results[0];

        const imgSql = 'SELECT image_path FROM property_images WHERE property_id = ?';
        db.query(imgSql, [propertyId], (imgErr, images) => {
            if (imgErr) return res.status(500).json({ message: 'Error fetching images', error: imgErr });

            property.images = images.map(img => img.image_path);
            res.json(property);
        });
    });
});

// EDIT PROPERTY (protected, owner only)
router.put('/:id', protect, (req, res) => {
    const propertyId = req.params.id;
    const userId = req.userId;
    const {
        title, description, price, location, property_type, purpose,
        negotiable_price, address, plot_size, built_up_area, carpet_area,
        floor_number, total_floors, bedrooms, bathrooms, balconies,
        parking, furnished_status, property_age, facing, ownership_type,
        availability_date, nearby_landmarks, latitude, longitude,
        plot_size_unit, built_up_area_unit, carpet_area_unit
    } = req.body;

    const checkSql = 'SELECT * FROM properties WHERE id = ?';
    db.query(checkSql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });

        if (results[0].user_id !== userId) {
            return res.status(403).json({ message: 'You are not authorized to edit this property' });
        }
        const existingIsOfficial = results[0].is_official;

        resolveUnits(
            { plot_size_unit, built_up_area_unit, carpet_area_unit },
            {
                plot: results[0].plot_size_unit || 'sqft',
                built: results[0].built_up_area_unit || 'sqft',
                carpet: results[0].carpet_area_unit || 'sqft'
            },
            (unitErr, units) => {
                if (unitErr) return res.status(500).json({ message: 'Error checking area units', error: unitErr });

                const updateSql = `UPDATE properties SET 
                    title=?, description=?, price=?, location=?, property_type=?, purpose=?,
                    negotiable_price=?, address=?, plot_size=?, built_up_area=?, carpet_area=?,
                    floor_number=?, total_floors=?, bedrooms=?, bathrooms=?, balconies=?,
                    parking=?, furnished_status=?, property_age=?, facing=?, ownership_type=?,
                    availability_date=?, nearby_landmarks=?, latitude=?, longitude=?, is_official=?,
                    plot_size_unit=?, built_up_area_unit=?, carpet_area_unit=?
                    WHERE id=?`;

                db.query(updateSql, [
                    title, description, price, location, property_type, purpose,
                    isTrue(negotiable_price) ? 1 : 0, address, plot_size || null, built_up_area || null, carpet_area || null,
                    floor_number || null, total_floors || null, bedrooms, bathrooms, balconies || null,
                    isTrue(parking) ? 1 : 0, furnished_status, property_age, facing || null, ownership_type || null,
                    availability_date || null, nearby_landmarks || null, latitude || null, longitude || null, existingIsOfficial,
                    units.plot, units.built, units.carpet, propertyId
                ], (updateErr) => {
                    if (updateErr) return res.status(500).json({ message: 'Error updating property', error: updateErr });
                    res.json({ message: 'Property updated successfully!' });
                });
            }
        );
    });
});

// DELETE PROPERTY (protected, owner only)
router.delete('/:id', protect, (req, res) => {
    const propertyId = req.params.id;
    const userId = req.userId;

    const checkSql = 'SELECT * FROM properties WHERE id = ?';
    db.query(checkSql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });

        if (results[0].user_id !== userId) {
            return res.status(403).json({ message: 'You are not authorized to delete this property' });
        }

        const deleteImagesSql = 'DELETE FROM property_images WHERE property_id = ?';
        db.query(deleteImagesSql, [propertyId], (imgErr) => {
            if (imgErr) return res.status(500).json({ message: 'Error deleting property images', error: imgErr });

            const deleteMessagesSql = 'DELETE FROM messages WHERE property_id = ?';
            db.query(deleteMessagesSql, [propertyId], (msgErr) => {
                if (msgErr) return res.status(500).json({ message: 'Error deleting property messages', error: msgErr });

                const deleteReportsSql = 'DELETE FROM reports WHERE property_id = ?';
                db.query(deleteReportsSql, [propertyId], (repErr) => {
                    if (repErr) return res.status(500).json({ message: 'Error deleting property reports', error: repErr });

                    const deleteSql = 'DELETE FROM properties WHERE id = ?';
                    db.query(deleteSql, [propertyId], (deleteErr) => {
                        if (deleteErr) return res.status(500).json({ message: 'Error deleting property', error: deleteErr });
                        res.json({ message: 'Property deleted successfully!' });
                    });
                });
            });
        });
    });
});

// DELETE SINGLE IMAGE
router.delete('/image/:imageId', protect, (req, res) => {
    const imageId = req.params.imageId;
    const userId = req.userId;

    // Check image belongs to user's property
    const checkSql = `
        SELECT pi.id, p.user_id 
        FROM property_images pi 
        JOIN properties p ON pi.property_id = p.id 
        WHERE pi.id = ?
    `;
    db.query(checkSql, [imageId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Image not found' });
        if (results[0].user_id !== userId) return res.status(403).json({ message: 'Not authorized' });

        const deleteSql = 'DELETE FROM property_images WHERE id = ?';
        db.query(deleteSql, [imageId], (deleteErr) => {
            if (deleteErr) return res.status(500).json({ message: 'Error deleting image', error: deleteErr });
            res.json({ message: 'Image deleted successfully!' });
        });
    });
});

// ADD IMAGES TO EXISTING PROPERTY
router.post('/image/:propertyId', protect, upload.array('images', 5), (req, res) => {
    const propertyId = req.params.propertyId;
    const userId = req.userId;

    const checkSql = 'SELECT * FROM properties WHERE id = ?';
    db.query(checkSql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });
        if (results[0].user_id !== userId) return res.status(403).json({ message: 'Not authorized' });

        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ message: 'No images provided' });
        }

        const imageValues = req.files.map(file => [propertyId, file.path]);
        const imgSql = 'INSERT INTO property_images (property_id, image_path) VALUES ?';
        db.query(imgSql, [imageValues], (imgErr) => {
            if (imgErr) return res.status(500).json({ message: 'Error adding images', error: imgErr });
            res.status(201).json({ message: 'Images added successfully!' });
        });
    });
});

// REPORT PROPERTY
router.post('/report/:propertyId', protect, (req, res) => {
    const propertyId = req.params.propertyId;
    const reporter_id = req.userId;
    const { reason } = req.body;

    if (!reason) {
        return res.status(400).json({ message: 'Please provide a reason for reporting' });
    }

    // Check property exists
    const checkSql = 'SELECT * FROM properties WHERE id = ?';
    db.query(checkSql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });

        // Check if user already reported this property
        const dupSql = 'SELECT * FROM reports WHERE property_id = ? AND reporter_id = ?';
        db.query(dupSql, [propertyId, reporter_id], (dupErr, dupResults) => {
            if (dupErr) return res.status(500).json({ message: 'Server error', error: dupErr });
            if (dupResults.length > 0) {
                return res.status(400).json({ message: 'You have already reported this property' });
            }

            // Save report
            const sql = 'INSERT INTO reports (property_id, reporter_id, reason) VALUES (?, ?, ?)';
            db.query(sql, [propertyId, reporter_id, reason], async (insertErr) => {
                if (insertErr) return res.status(500).json({ message: 'Error saving report', error: insertErr });

                // Send email to admin
                const { sendReportEmail } = require('../utils/email');
                await sendReportEmail(
                    results[0].title,
                    propertyId,
                    reason,
                    reporter_id
                );

                res.status(201).json({ message: 'Report submitted successfully. Thank you!' });
            });
        });
    });
});

// UPDATE PROPERTY STATUS (sold/rented/available)
router.put('/status/:id', protect, (req, res) => {
    const propertyId = req.params.id;
    const userId = req.userId;
    const { status } = req.body;

    if (!['available', 'sold', 'rented'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status' });
    }

    const checkSql = 'SELECT * FROM properties WHERE id = ?';
    db.query(checkSql, [propertyId], (err, results) => {
        if (err) return res.status(500).json({ message: 'Server error', error: err });
        if (results.length === 0) return res.status(404).json({ message: 'Property not found' });
        if (results[0].user_id !== userId) return res.status(403).json({ message: 'Not authorized' });

        const updateSql = 'UPDATE properties SET status = ? WHERE id = ?';
        db.query(updateSql, [status, propertyId], (updateErr) => {
            if (updateErr) return res.status(500).json({ message: 'Error updating status', error: updateErr });
            res.json({ message: `Property marked as ${status}!` });
        });
    });
});

module.exports = router;