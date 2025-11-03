require('dotenv').config();
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const app = express();
app.use(express.json());

const port = process.env.PORT || 3001;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

app.get('/', (req, res) => {
  res.send('Hello from the casino backend!');
});

app.post('/create-checkout-session', async (req, res) => {
  const { amount, userId } = req.body;

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    line_items: [
      {
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'Casino Credits',
          },
          unit_amount: amount * 100, // Amount in cents
        },
        quantity: 1,
      },
    ],
    mode: 'payment',
    success_url: `${req.headers.origin}/wallet?success=true`,
    cancel_url: `${req.headers.origin}/wallet?canceled=true`,
    metadata: {
      userId,
    },
  });

  res.json({ id: session.id });
});

app.post('/webhook', express.raw({type: 'application/json'}), async (req, res) => {
  const sig = req.headers['stripe-signature'];

  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    res.status(400).send(`Webhook Error: ${err.message}`);
    return;
  }

  // Handle the event
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = session.metadata.userId;
    const amount = session.amount_total / 100; // Amount in dollars

    // Update user balance in Supabase
    const { data, error } = await supabase
      .from('users')
      .select('balance')
      .eq('id', userId)
      .single();

    if (error) {
      console.error('Error fetching user balance:', error);
      return res.status(500).send('Internal Server Error');
    }

    const newBalance = data.balance + amount;

    const { error: updateError } = await supabase
      .from('users')
      .update({ balance: newBalance })
      .eq('id', userId);

    if (updateError) {
      console.error('Error updating user balance:', updateError);
      return res.status(500).send('Internal Server Error');
    }

    console.log(`User ${userId} balance updated to ${newBalance}`);
  }

  res.json({received: true});
});

app.post('/request-withdrawal', async (req, res) => {
  const { userId, amount } = req.body;

  // 1. Check if user has sufficient balance
  const { data: user, error: userError } = await supabase
    .from('users')
    .select('balance')
    .eq('id', userId)
    .single();

  if (userError || !user) {
    return res.status(400).send('User not found.');
  }

  if (user.balance < amount) {
    return res.status(400).send('Insufficient balance.');
  }

  // 2. Create a withdrawal request
  const { error: withdrawalError } = await supabase
    .from('transactions')
    .insert([{ user_id: userId, amount, type: 'withdrawal', status: 'pending' }]);

  if (withdrawalError) {
    console.error('Error creating withdrawal request:', withdrawalError);
    return res.status(500).send('Internal Server Error');
  }

  res.status(200).send('Withdrawal request submitted.');
});

app.listen(port, () => {
  console.log(`Server listening at http://localhost:${port}`);
});
